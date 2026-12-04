"""
DAG: reviews_pipeline
Toutes les 2 min, récupère les BATCH_SIZE reviews non traitées les plus anciennes,
calcule ratio_helpfull, détecte la langue, prédit la note via le service
d'inférence ONNX (nlptown/bert-base-multilingual-uncased-sentiment, voir
inference/), insère dans amazon.reviews_cleaned et enregistre les temps
d'exécution par étape dans amazon.pipeline_runs, avec le device utilisé par
BERT (GPU ou CPU) pour ne pas mélanger les deux dans les moyennes.
"""

from airflow import DAG
from airflow.operators.python import PythonOperator
from datetime import datetime, timedelta, timezone
import os
import time
import logging

log = logging.getLogger(__name__)

DEFAULT_ARGS = {
    "owner": "airflow",
    "retries": 0,
}

CH_CONN = dict(
    host="clickhouse",
    port=9000,
    database="amazon",
    user="default",
    password="",
)

BATCH_SIZE = 250  # ~50 ms/avis côté BERT → ~13 s par run

# Service d'inférence ONNX (modèle chargé une fois, gardé en mémoire)
INFERENCE_URL = os.environ.get("INFERENCE_URL", "http://inference:8001").rstrip("/")


def _detecter_langue(texte: str) -> str:
    from langdetect import detect
    if isinstance(texte, str) and texte.strip():
        try:
            return detect(texte)
        except Exception:
            return "inconnu"
    return "vide"


def _device_bert(requests) -> str:
    """« GPU » ou « CPU » selon le provider ONNX du modèle de sentiment ;
    chaîne vide si le service ne répond pas."""
    try:
        provider = requests.get(f"{INFERENCE_URL}/health", timeout=5).json().get("sentiment_device") or ""
    except Exception:
        return ""
    if not provider:
        return ""
    return "GPU" if provider.startswith("CUDA") else "CPU"


def fetch_clean_insert(**_context):
    import requests
    from clickhouse_driver import Client
    from langdetect import DetectorFactory

    DetectorFactory.seed = 0

    client = Client(**CH_CONN)

    client.execute("""
        CREATE TABLE IF NOT EXISTS amazon.pipeline_runs (
            run_at      DateTime,
            batch_size  UInt16,
            t_fetch_ms  UInt32,
            t_lang_ms   UInt32,
            t_bert_ms   UInt32,
            t_insert_ms UInt32,
            t_total_ms  UInt32,
            device      LowCardinality(String) DEFAULT ''
        ) ENGINE = MergeTree() ORDER BY run_at
    """)
    # Tables créées avant l'ajout de la colonne
    client.execute("ALTER TABLE amazon.pipeline_runs ADD COLUMN IF NOT EXISTS device LowCardinality(String) DEFAULT ''")

    t_start = time.perf_counter()

    # ── 1. Fetch ──────────────────────────────────────────────────────────────
    t0 = time.perf_counter()
    rows = client.execute(
        """
        SELECT reviewerID, asin, summary, reviewText, helpful, overall, unixReviewTime
        FROM reviews
        WHERE (reviewerID, asin) NOT IN (
            SELECT reviewerID, asin FROM reviews_cleaned
        )
        ORDER BY unixReviewTime ASC
        LIMIT %(batch_size)s
        """,
        {"batch_size": BATCH_SIZE},
    )
    t_fetch_ms = int((time.perf_counter() - t0) * 1000)

    if not rows:
        log.info("Toutes les reviews ont déjà été traitées.")
        return

    log.info("Batch fetched : %d reviews", len(rows))

    # ── 2. Langue ─────────────────────────────────────────────────────────────
    t0 = time.perf_counter()
    langues = [_detecter_langue(row[3]) for row in rows]
    t_lang_ms = int((time.perf_counter() - t0) * 1000)

    # ── 3. BERT inference (service ONNX) ──────────────────────────────────────
    # Le summary est répété 3× en tête pour lui donner plus de poids
    # face au reviewText qui peut être long et bruité
    texts = [
        (f"{row[2]}. {row[2]}. {row[2]}. {row[3]}" if row[2] and row[2].strip() else row[3])[:512]
        for row in rows
    ]
    t0 = time.perf_counter()
    resp = requests.post(f"{INFERENCE_URL}/predict", json={"texts": texts}, timeout=120)
    resp.raise_for_status()
    predictions = resp.json()["predictions"]
    t_bert_ms = int((time.perf_counter() - t0) * 1000)
    device = _device_bert(requests)
    log.info("BERT (ONNX, %s) terminé en %d ms", device or "device inconnu", t_bert_ms)

    # ── 4. Build batch ────────────────────────────────────────────────────────
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    batch = []
    for (reviewer_id, asin, summary, review_text, helpful, overall, unix_ts), langue, pred in zip(rows, langues, predictions):
        votes_utiles = helpful[0] if helpful else 0
        votes_totaux = helpful[1] if len(helpful) > 1 else 0
        ratio = float(votes_utiles / votes_totaux * 100) if votes_totaux > 0 else None
        overall_predict = int(pred["overall_predict"])  # 1 à 5

        batch.append({
            "reviewerID":      reviewer_id,
            "asin":            asin,
            "summary":         summary,
            "reviewText":      review_text,
            "ratio_helpfull":  ratio,
            "overall":         float(overall),
            "langue":          langue,
            "overall_predict": overall_predict,
            "unixReviewTime":  unix_ts,
            "ingestedAt":      now,
        })

    # ── 5. Insert reviews_cleaned ─────────────────────────────────────────────
    t0 = time.perf_counter()
    client.execute(
        """
        INSERT INTO reviews_cleaned
        (reviewerID, asin, summary, reviewText, ratio_helpfull, overall,
         langue, overall_predict, unixReviewTime, ingestedAt)
        VALUES
        """,
        batch,
    )
    t_insert_ms = int((time.perf_counter() - t0) * 1000)

    t_total_ms = int((time.perf_counter() - t_start) * 1000)

    # ── 6. Enregistrement des métriques ───────────────────────────────────────
    client.execute(
        "INSERT INTO pipeline_runs (run_at, batch_size, t_fetch_ms, t_lang_ms, t_bert_ms, t_insert_ms, t_total_ms, device) VALUES",
        [{
            "run_at":      now,
            "batch_size":  len(batch),
            "t_fetch_ms":  t_fetch_ms,
            "t_lang_ms":   t_lang_ms,
            "t_bert_ms":   t_bert_ms,
            "t_insert_ms": t_insert_ms,
            "t_total_ms":  t_total_ms,
            "device":      device,
        }],
    )

    log.info(
        "Inséré %d reviews | fetch=%dms  lang=%dms  bert=%dms  insert=%dms  total=%dms",
        len(batch), t_fetch_ms, t_lang_ms, t_bert_ms, t_insert_ms, t_total_ms,
    )


with DAG(
    dag_id="reviews_pipeline",
    default_args=DEFAULT_ARGS,
    schedule_interval="*/2 * * * *",
    start_date=datetime(2026, 1, 1),
    catchup=False,
    max_active_runs=1,
    tags=["amazon"],
) as dag:

    PythonOperator(
        task_id="fetch_clean_insert",
        python_callable=fetch_clean_insert,
        execution_timeout=timedelta(minutes=15),
    )
