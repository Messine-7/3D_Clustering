from fastapi import FastAPI, Query, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from typing import Optional
from datetime import datetime
from .db import get_client

app = FastAPI(title="Amazon Reviews API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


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


# ─── Endpoints existants ──────────────────────────────────────────────────────

@app.get("/health")
def health():
    client = get_client()
    client.execute("SELECT 1")
    return {"status": "ok"}


@app.get("/reviews", response_model=list[Review])
def list_reviews(
    asin: Optional[str] = Query(None),
    min_rating: Optional[float] = Query(None, ge=1, le=5),
    max_rating: Optional[float] = Query(None, ge=1, le=5),
    limit: int = Query(20, ge=1, le=500),
    offset: int = Query(0, ge=0),
):
    client = get_client()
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
        SELECT reviewerID, asin, reviewerName, helpful,
               reviewText, overall, summary, reviewTime, unixReviewTime
        FROM reviews {where}
        ORDER BY unixReviewTime DESC
        LIMIT %(limit)s OFFSET %(offset)s
        """, params,
    )
    keys = ["reviewerID","asin","reviewerName","helpful","reviewText","overall","summary","reviewTime","unixReviewTime"]
    return [Review(**dict(zip(keys, row))) for row in rows]


@app.get("/reviews/{reviewer_id}", response_model=list[Review])
def reviews_by_reviewer(reviewer_id: str, limit: int = Query(20, ge=1, le=500)):
    client = get_client()
    rows = client.execute(
        """
        SELECT reviewerID, asin, reviewerName, helpful,
               reviewText, overall, summary, reviewTime, unixReviewTime
        FROM reviews WHERE reviewerID = %(reviewer_id)s
        ORDER BY unixReviewTime DESC LIMIT %(limit)s
        """,
        {"reviewer_id": reviewer_id, "limit": limit},
    )
    if not rows:
        raise HTTPException(status_code=404, detail="Reviewer not found")
    keys = ["reviewerID","asin","reviewerName","helpful","reviewText","overall","summary","reviewTime","unixReviewTime"]
    return [Review(**dict(zip(keys, row))) for row in rows]


@app.get("/products/stats", response_model=list[ProductStats])
def product_stats(limit: int = Query(50, ge=1, le=500), min_reviews: int = Query(1, ge=1)):
    client = get_client()
    rows = client.execute(
        """
        SELECT asin, count() AS rc, avg(overall), min(overall), max(overall)
        FROM reviews GROUP BY asin HAVING rc >= %(min_reviews)s
        ORDER BY rc DESC LIMIT %(limit)s
        """,
        {"limit": limit, "min_reviews": min_reviews},
    )
    keys = ["asin","review_count","avg_rating","min_rating","max_rating"]
    return [ProductStats(**dict(zip(keys, row))) for row in rows]


@app.get("/products/{asin}/stats", response_model=ProductStats)
def product_detail_stats(asin: str):
    client = get_client()
    rows = client.execute(
        """
        SELECT asin, count(), avg(overall), min(overall), max(overall)
        FROM reviews WHERE asin = %(asin)s GROUP BY asin
        """,
        {"asin": asin},
    )
    if not rows:
        raise HTTPException(status_code=404, detail="Product not found")
    keys = ["asin","review_count","avg_rating","min_rating","max_rating"]
    return ProductStats(**dict(zip(keys, rows[0])))


# ─── Dashboard Analyst ────────────────────────────────────────────────────────

@app.get("/analytics/sentiment-curve")
def sentiment_curve(asin: Optional[str] = None):
    client = get_client()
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


@app.get("/analytics/top-products")
def top_products(limit: int = Query(10, ge=1, le=50)):
    client = get_client()
    rows = client.execute(
        """
        SELECT asin,
               round(avg(overall_predict), 2)  AS avg_rating,
               count()                         AS cnt
        FROM reviews_cleaned
        WHERE overall_predict > 0
        GROUP BY asin HAVING cnt >= 2
        ORDER BY avg_rating DESC, cnt DESC
        LIMIT %(limit)s
        """,
        {"limit": limit},
    )
    return [
        {"asin": r[0], "avg_rating": r[1], "review_count": r[2]}
        for r in rows
    ]


@app.get("/analytics/worst-products")
def worst_products(limit: int = Query(10, ge=1, le=50)):
    client = get_client()
    rows = client.execute(
        """
        SELECT asin,
               round(avg(overall_predict), 2) AS avg_rating,
               count()                        AS cnt
        FROM reviews_cleaned
        WHERE overall_predict > 0
        GROUP BY asin HAVING cnt >= 2
        ORDER BY avg_rating ASC, cnt DESC
        LIMIT %(limit)s
        """,
        {"limit": limit},
    )
    return [{"asin": r[0], "avg_rating": r[1], "review_count": r[2]} for r in rows]


@app.get("/analytics/haters")
def hater_profiles(
    min_reviews: int = Query(2, ge=1),
    max_avg: float = Query(2.5, ge=1.0, le=5.0),
):
    client = get_client()
    rows = client.execute(
        """
        SELECT reviewerID,
               count()                        AS cnt,
               round(avg(overall_predict), 2) AS avg_predict
        FROM reviews_cleaned
        WHERE overall_predict > 0
        GROUP BY reviewerID
        HAVING cnt >= %(min_reviews)s AND avg_predict <= %(max_avg)s
        ORDER BY avg_predict ASC
        LIMIT 25
        """,
        {"min_reviews": min_reviews, "max_avg": max_avg},
    )
    return [
        {"reviewerID": r[0], "review_count": r[1], "avg_predict": r[2]}
        for r in rows
    ]


@app.get("/analytics/pipeline-metrics")
def pipeline_metrics(limit: int = Query(50, ge=1, le=200)):
    client = get_client()
    try:
        rows = client.execute(
            """
            SELECT * FROM (
                SELECT run_at, batch_size, t_fetch_ms, t_lang_ms, t_bert_ms, t_insert_ms, t_total_ms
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
        }
        for r in rows
    ]


@app.get("/analytics/kmeans-metrics")
def kmeans_metrics(limit: int = Query(50, ge=1, le=200)):
    """Temps de chaque run du DAG kmeans_pipeline : embeddings, clustering
    (UMAP + HDBSCAN, ou K-Means pour les anciens runs) et LLM."""
    client = get_client()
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
def language_distribution(limit: int = Query(3, ge=1, le=10)):
    client = get_client()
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
def sentiment_distribution(asin: Optional[str] = None):
    client = get_client()
    where = "WHERE overall_predict > 0" + (" AND asin = %(asin)s" if asin else "")
    params = {"asin": asin} if asin else {}
    rows = client.execute(
        f"SELECT toInt8(overall_predict) AS star, count() AS cnt FROM reviews_cleaned {where} GROUP BY star ORDER BY star ASC",
        params,
    )
    return [{"star": r[0], "count": r[1]} for r in rows]


# ─── Dashboard Data Science ───────────────────────────────────────────────────

@app.get("/datascience/overall-comparison")
def overall_comparison():
    client = get_client()
    actual = client.execute(
        "SELECT toInt8(overall) AS star, count() FROM reviews_cleaned GROUP BY star ORDER BY star ASC"
    )
    predicted = client.execute(
        "SELECT toInt8(overall_predict) AS star, count() FROM reviews_cleaned WHERE overall_predict > 0 GROUP BY star ORDER BY star ASC"
    )
    pred_dict = {r[0]: r[1] for r in predicted}
    return [{"star": r[0], "actual": r[1], "predicted": pred_dict.get(r[0], 0)} for r in actual]


@app.get("/datascience/prediction-stats")
def prediction_stats():
    client = get_client()
    rows = client.execute("""
        SELECT
            -- Juste à 1 étoile près : confondre 4 et 5 étoiles est une petite erreur,
            -- confondre 1 et 5 en est une grosse (la RMSE mesure la taille des écarts)
            countIf(abs(toInt8(overall) - toInt8(overall_predict)) <= 1) AS correct,
            countIf(abs(toInt8(overall) - toInt8(overall_predict)) > 1) AS wrong,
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
def cluster_descriptions():
    client = get_client()
    try:
        rows = client.execute(
            "SELECT cluster_id, description FROM cluster_descriptions ORDER BY cluster_id ASC"
        )
    except Exception:
        return {}
    return {str(int(r[0])): r[1] for r in rows}


@app.get("/datascience/cluster-keywords")
def cluster_keywords():
    client = get_client()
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
def cluster_viz():
    # Coordonnées 3D calculées par le DAG kmeans_pipeline (UMAP des embeddings,
    # table cluster_points réécrite à chaque run). Onglet Analyse : note prédite seulement.
    client = get_client()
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
