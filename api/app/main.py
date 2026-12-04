import os
from datetime import datetime
from typing import Optional

from clickhouse_driver import Client
from fastapi import Depends, FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from .db import get_client

app = FastAPI(title="Amazon Reviews API", version="1.0.0")

# Le frontend passe par le proxy de Vite (même origine) ; CORS ne sert qu'aux appels
# directs depuis un navigateur. Lecture seule, origines locales uniquement.
app.add_middleware(
    CORSMiddleware,
    allow_origins=os.getenv("CORS_ORIGINS", "http://localhost:5173").split(","),
    allow_methods=["GET"],
    allow_headers=["*"],
)

DB = Depends(get_client)


REVIEW_COLUMNS = ["reviewerID", "asin", "reviewerName", "helpful", "reviewText",
                  "overall", "summary", "reviewTime", "unixReviewTime"]
STATS_COLUMNS = ["asin", "review_count", "avg_rating", "min_rating", "max_rating"]


class Review(BaseModel):
    reviewerID: str
    asin: str
    reviewerName: str
    helpful: list[int]
    reviewText: str
    overall: float
    summary: str
    reviewTime: str
    unixReviewTime: datetime


class ProductStats(BaseModel):
    asin: str
    review_count: int
    avg_rating: float
    min_rating: float
    max_rating: float


# ─── Avis et produits ─────────────────────────────────────────────────────────

@app.get("/health")
def health(client: Client = DB):
    client.execute("SELECT 1")
    return {"status": "ok"}


@app.get("/reviews", response_model=list[Review])
def list_reviews(
    asin: Optional[str] = Query(None),
    min_rating: Optional[float] = Query(None, ge=1, le=5),
    max_rating: Optional[float] = Query(None, ge=1, le=5),
    limit: int = Query(20, ge=1, le=500),
    offset: int = Query(0, ge=0),
    client: Client = DB,
):
    conditions, params = [], {}
    if asin:
        conditions.append("asin = %(asin)s"); params["asin"] = asin
    if min_rating is not None:
        conditions.append("overall >= %(min_rating)s"); params["min_rating"] = min_rating
    if max_rating is not None:
        conditions.append("overall <= %(max_rating)s"); params["max_rating"] = max_rating
    where = ("WHERE " + " AND ".join(conditions)) if conditions else ""
    params.update({"limit": limit, "offset": offset})
    rows = client.execute(
        f"""
        SELECT {", ".join(REVIEW_COLUMNS)}
        FROM reviews {where}
        ORDER BY unixReviewTime DESC
        LIMIT %(limit)s OFFSET %(offset)s
        """, params,
    )
    return [Review(**dict(zip(REVIEW_COLUMNS, row))) for row in rows]


@app.get("/products/stats", response_model=list[ProductStats])
def product_stats(limit: int = Query(50, ge=1, le=500), min_reviews: int = Query(1, ge=1), client: Client = DB):
    rows = client.execute(
        """
        SELECT asin, count() AS rc, avg(overall), min(overall), max(overall)
        FROM reviews GROUP BY asin HAVING rc >= %(min_reviews)s
        ORDER BY rc DESC LIMIT %(limit)s
        """,
        {"limit": limit, "min_reviews": min_reviews},
    )
    return [ProductStats(**dict(zip(STATS_COLUMNS, row))) for row in rows]


@app.get("/products/{asin}/stats", response_model=ProductStats)
def product_detail_stats(asin: str, client: Client = DB):
    rows = client.execute(
        """
        SELECT asin, count(), avg(overall), min(overall), max(overall)
        FROM reviews WHERE asin = %(asin)s GROUP BY asin
        """,
        {"asin": asin},
    )
    if not rows:
        raise HTTPException(status_code=404, detail="Product not found")
    return ProductStats(**dict(zip(STATS_COLUMNS, rows[0])))


# ─── Dashboard Analyst ────────────────────────────────────────────────────────

@app.get("/analytics/sentiment-curve")
def sentiment_curve(asin: Optional[str] = None, client: Client = DB):
    where = "WHERE asin = %(asin)s" if asin else ""
    params = {"asin": asin} if asin else {}
    rows = client.execute(
        f"""
        SELECT toStartOfMonth(unixReviewTime) AS month,
               round(avg(overall), 2)          AS avg_actual,
               round(avg(overall_predict), 2)  AS avg_predict,
               count()                         AS cnt
        FROM reviews_cleaned {where}
        GROUP BY month ORDER BY month ASC
        """,
        params,
    )
    return [
        {"date": str(r[0])[:7], "avg_actual": r[1], "avg_predict": r[2], "count": r[3]}
        for r in rows
    ]


def _ranked_products(client: Client, limit: int, best: bool) -> list[dict]:
    """Produits classés par note moyenne prédite (au moins 2 avis prédits)."""
    order = "DESC" if best else "ASC"  # valeur fixe, jamais issue de la requête
    rows = client.execute(
        f"""
        SELECT asin,
               round(avg(overall_predict), 2) AS avg_rating,
               count()                        AS cnt
        FROM reviews_cleaned
        WHERE overall_predict > 0
        GROUP BY asin HAVING cnt >= 2
        ORDER BY avg_rating {order}, cnt DESC
        LIMIT %(limit)s
        """,
        {"limit": limit},
    )
    return [{"asin": r[0], "avg_rating": r[1], "review_count": r[2]} for r in rows]


@app.get("/analytics/top-products")
def top_products(limit: int = Query(10, ge=1, le=50), client: Client = DB):
    return _ranked_products(client, limit, best=True)


@app.get("/analytics/worst-products")
def worst_products(limit: int = Query(10, ge=1, le=50), client: Client = DB):
    return _ranked_products(client, limit, best=False)


@app.get("/analytics/pipeline-metrics")
def pipeline_metrics(limit: int = Query(50, ge=1, le=200), client: Client = DB):
    try:
        rows = client.execute(
            """
            SELECT * FROM (
                SELECT run_at, batch_size, t_fetch_ms, t_lang_ms, t_bert_ms, t_insert_ms, t_total_ms, device
                FROM pipeline_runs
                ORDER BY run_at DESC
                LIMIT %(limit)s
            ) ORDER BY run_at ASC
            """,
            {"limit": limit},
        )
    except Exception:
        return []
    return [
        {
            "run_at":      str(r[0])[:16],
            "batch_size":  r[1],
            "t_fetch_ms":  r[2],
            "t_lang_ms":   r[3],
            "t_bert_ms":   r[4],
            "t_insert_ms": r[5],
            "t_total_ms":  r[6],
            "device":      r[7] or None,
        }
        for r in rows
    ]


@app.get("/analytics/pipeline-queue")
def pipeline_queue(client: Client = DB):
    """État de la file du DAG reviews_pipeline : avis chargés, avis traités,
    dernier run enregistré (UTC). Sert à distinguer « file vide » de « DAG arrêté »."""
    try:
        total = client.execute("SELECT count() FROM reviews")[0][0]
        processed = client.execute("SELECT uniqExact(reviewerID, asin) FROM reviews_cleaned")[0][0]
        last = client.execute("SELECT max(run_at), count() FROM pipeline_runs")[0]
    except Exception:
        return None
    return {
        "total":       total,
        "processed":   processed,
        "pending":     max(total - processed, 0),
        "last_run_at": str(last[0])[:16] if last[1] else None,
    }


@app.get("/analytics/kmeans-metrics")
def kmeans_metrics(limit: int = Query(50, ge=1, le=200), client: Client = DB):
    """Temps de chaque run du DAG kmeans_pipeline : embeddings, clustering
    (UMAP + HDBSCAN, ou K-Means pour les anciens runs) et LLM."""
    try:
        rows = client.execute(
            """
            SELECT * FROM (
                SELECT run_at, n_reviews, n_clusters, llm_model, t_kmeans_ms, t_llm_ms, t_total_ms,
                       t_embed_ms, n_noise, method
                FROM kmeans_runs
                ORDER BY run_at DESC
                LIMIT %(limit)s
            ) ORDER BY run_at ASC
            """,
            {"limit": limit},
        )
    except Exception:
        return []
    return [
        {
            "run_at":      str(r[0])[:16],
            "n_reviews":   r[1],
            "n_clusters":  r[2],
            "llm_model":   r[3],
            "t_kmeans_ms": r[4],
            "t_llm_ms":    r[5],
            "t_total_ms":  r[6],
            "t_embed_ms":  r[7],
            "n_noise":     r[8],
            "method":      r[9],
        }
        for r in rows
    ]


@app.get("/analytics/language-distribution")
def language_distribution(limit: int = Query(3, ge=1, le=10), client: Client = DB):
    rows = client.execute(
        """
        SELECT langue, count() AS cnt
        FROM reviews_cleaned
        GROUP BY langue
        ORDER BY cnt DESC
        LIMIT %(limit)s
        """,
        {"limit": limit},
    )
    total = sum(r[1] for r in rows)
    return [
        {"langue": r[0], "count": r[1], "pct": round(r[1] / total * 100, 1) if total else 0}
        for r in rows
    ]


@app.get("/analytics/distribution")
def sentiment_distribution(asin: Optional[str] = None, client: Client = DB):
    where = "WHERE overall_predict > 0" + (" AND asin = %(asin)s" if asin else "")
    params = {"asin": asin} if asin else {}
    rows = client.execute(
        f"SELECT toInt8(overall_predict) AS star, count() AS cnt FROM reviews_cleaned {where} GROUP BY star ORDER BY star ASC",
        params,
    )
    return [{"star": r[0], "count": r[1]} for r in rows]


# ─── Monitoring et clusters ───────────────────────────────────────────────────

@app.get("/datascience/overall-comparison")
def overall_comparison(client: Client = DB):
    actual = client.execute(
        "SELECT toInt8(overall) AS star, count() FROM reviews_cleaned GROUP BY star ORDER BY star ASC"
    )
    predicted = client.execute(
        "SELECT toInt8(overall_predict) AS star, count() FROM reviews_cleaned WHERE overall_predict > 0 GROUP BY star ORDER BY star ASC"
    )
    pred_dict = {r[0]: r[1] for r in predicted}
    return [{"star": r[0], "actual": r[1], "predicted": pred_dict.get(r[0], 0)} for r in actual]


@app.get("/datascience/prediction-stats")
def prediction_stats(client: Client = DB):
    rows = client.execute("""
        SELECT
            -- Juste = exactement la note donnée ; la RMSE mesure la taille des écarts
            countIf(toInt8(overall) = toInt8(overall_predict))  AS correct,
            countIf(toInt8(overall) != toInt8(overall_predict)) AS wrong,
            round(sqrt(avg(pow(overall - overall_predict, 2))), 3) AS rmse
        FROM reviews_cleaned
        WHERE overall_predict > 0
    """)
    if not rows or (rows[0][0] + rows[0][1]) == 0:
        return {"correct": 0, "wrong": 0, "rmse": 0.0, "accuracy": 0.0}
    r = rows[0]
    total = int(r[0]) + int(r[1])
    return {
        "correct":  int(r[0]),
        "wrong":    int(r[1]),
        "rmse":     float(r[2]),
        "accuracy": round(int(r[0]) / total * 100, 1),
    }


@app.get("/datascience/cluster-descriptions")
def cluster_descriptions(client: Client = DB):
    try:
        rows = client.execute(
            "SELECT cluster_id, description FROM cluster_descriptions ORDER BY cluster_id ASC"
        )
    except Exception:
        return {}
    return {str(int(r[0])): r[1] for r in rows}


@app.get("/datascience/cluster-keywords")
def cluster_keywords(client: Client = DB):
    try:
        rows = client.execute("""
            SELECT cluster_id, word, score
            FROM cluster_keywords
            ORDER BY cluster_id ASC, score DESC
        """)
    except Exception:
        return {}
    result: dict = {}
    for r in rows:
        cid = str(int(r[0]))
        if cid not in result:
            result[cid] = []
        result[cid].append({"word": r[1], "score": round(float(r[2]), 4)})
    return result


@app.get("/datascience/clusters")
def cluster_viz(client: Client = DB):
    # Coordonnées 3D calculées par le DAG kmeans_pipeline (UMAP des embeddings,
    # table cluster_points réécrite à chaque run). Onglet Analyse : note prédite seulement.
    try:
        rows = client.execute(
            "SELECT x, y, z, cluster, overall_predict, asin, text FROM cluster_points"
        )
    except Exception:
        return []  # table pas encore créée : le DAG n'a pas tourné
    return [
        {
            "x": float(r[0]), "y": float(r[1]), "z": float(r[2]),
            "cluster": int(r[3]),
            "overall_predict": int(r[4]),
            "asin": r[5],
            "text": r[6],
        }
        for r in rows
    ]
