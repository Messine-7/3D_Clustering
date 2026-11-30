import os
import time
import logging
from contextlib import asynccontextmanager
from pathlib import Path
from typing import List

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

log = logging.getLogger("inference")
logging.basicConfig(level=logging.INFO)

MODEL_DIR = Path(os.getenv("MODEL_DIR", "/app/models/sentiment_onnx"))

# Loaded once at startup, kept warm for the lifetime of the process
classifier = None


def _label_to_star(label: str, score: float) -> int:
    """
    Maps a 3-class sentiment label + confidence score to a 1-5 star integer.
    positive  score=1.0 → 5 | score=0.5 → 3
    negative  score=1.0 → 1 | score=0.5 → 3
    neutral   any score → 3
    """
    deviation = (score - 0.5) * 2  # [0.5, 1.0] → [0.0, 1.0]
    if label == "positive":
        return max(1, min(5, round(3 + 2 * deviation)))
    if label == "negative":
        return max(1, min(5, round(3 - 2 * deviation)))
    return 3


@asynccontextmanager
async def lifespan(app: FastAPI):
    global classifier
    from optimum.onnxruntime import ORTModelForSequenceClassification
    from transformers import AutoTokenizer, pipeline

    log.info("Chargement du modèle ONNX depuis %s", MODEL_DIR)
    ort_model = ORTModelForSequenceClassification.from_pretrained(MODEL_DIR)
    tokenizer = AutoTokenizer.from_pretrained(MODEL_DIR)

    classifier = pipeline(
        "sentiment-analysis",
        model=ort_model,
        tokenizer=tokenizer,
        truncation=True,
        max_length=512,
        batch_size=16,
    )
    log.info("Modèle prêt — service opérationnel.")
    yield
    classifier = None


app = FastAPI(title="Inference Service", lifespan=lifespan)


class PredictRequest(BaseModel):
    texts: List[str]


class PredictResult(BaseModel):
    overall_predict: int
    label: str
    score: float


class PredictResponse(BaseModel):
    predictions: List[PredictResult]
    inference_ms: float


@app.post("/predict", response_model=PredictResponse)
def predict(req: PredictRequest):
    if classifier is None:
        raise HTTPException(status_code=503, detail="Modèle non chargé")
    t0 = time.perf_counter()
    results = classifier(req.texts)
    elapsed = (time.perf_counter() - t0) * 1000
    predictions = [
        PredictResult(
            overall_predict=_label_to_star(r["label"], r["score"]),
            label=r["label"],
            score=round(r["score"], 4),
        )
        for r in results
    ]
    return PredictResponse(predictions=predictions, inference_ms=round(elapsed, 1))


@app.get("/health")
def health():
    return {"status": "ok", "model_loaded": classifier is not None}
