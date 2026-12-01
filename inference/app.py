"""
Service d'inférence : note de 1 à 5 étoiles prédite pour des avis.

Modèle nlptown/bert-base-multilingual-uncased-sentiment exporté en ONNX
(voir export_model.py), chargé une seule fois au démarrage et gardé en mémoire.
Exécuté avec onnxruntime, sans PyTorch.
"""
import json
import logging
import os
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import List

import numpy as np
import onnxruntime as ort
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field
from transformers import AutoTokenizer

log = logging.getLogger("inference")
logging.basicConfig(level=logging.INFO)

MODEL_DIR = Path(os.getenv("MODEL_DIR", "/app/models/sentiment_onnx"))
BATCH_SIZE = int(os.getenv("BATCH_SIZE", "16"))
MAX_LENGTH = 512  # limite de BERT, en tokens

# Rempli au démarrage, gardé chaud pendant toute la vie du process
model: dict = {}


def _softmax(logits: np.ndarray) -> np.ndarray:
    e = np.exp(logits - logits.max(axis=1, keepdims=True))
    return e / e.sum(axis=1, keepdims=True)


@asynccontextmanager
async def lifespan(app: FastAPI):
    log.info("Chargement du modèle ONNX depuis %s", MODEL_DIR)
    t0 = time.perf_counter()
    session = ort.InferenceSession(str(MODEL_DIR / "model.onnx"), providers=["CPUExecutionProvider"])
    config = json.loads((MODEL_DIR / "config.json").read_text(encoding="utf-8"))
    model.update(
        session=session,
        tokenizer=AutoTokenizer.from_pretrained(MODEL_DIR),
        input_names={i.name for i in session.get_inputs()},
        # {0: "1 star", 1: "2 stars", …, 4: "5 stars"}
        id2label={int(k): v for k, v in config["id2label"].items()},
    )
    log.info("Modèle prêt en %.1f s, service opérationnel.", time.perf_counter() - t0)
    yield
    model.clear()


app = FastAPI(title="Inference Service", lifespan=lifespan)


class PredictRequest(BaseModel):
    texts: List[str] = Field(..., min_length=1, max_length=1000)


class PredictResult(BaseModel):
    overall_predict: int  # 1 à 5
    label: str            # « 4 stars »
    score: float          # probabilité de la classe retenue


class PredictResponse(BaseModel):
    predictions: List[PredictResult]
    inference_ms: float


@app.post("/predict", response_model=PredictResponse)
def predict(req: PredictRequest):
    if not model:
        raise HTTPException(status_code=503, detail="Modèle non chargé")
    session, tokenizer = model["session"], model["tokenizer"]

    t0 = time.perf_counter()
    predictions: List[PredictResult] = []
    for start in range(0, len(req.texts), BATCH_SIZE):
        chunk = req.texts[start:start + BATCH_SIZE]
        enc = tokenizer(chunk, padding=True, truncation=True, max_length=MAX_LENGTH, return_tensors="np")
        feeds = {k: v.astype(np.int64) for k, v in enc.items() if k in model["input_names"]}
        probs = _softmax(session.run(None, feeds)[0])
        for p in probs:
            idx = int(p.argmax())
            label = model["id2label"][idx]
            predictions.append(PredictResult(
                overall_predict=int(label.split()[0]),  # « 4 stars » → 4
                label=label,
                score=round(float(p[idx]), 4),
            ))
    elapsed = (time.perf_counter() - t0) * 1000
    return PredictResponse(predictions=predictions, inference_ms=round(elapsed, 1))


@app.get("/health")
def health():
    return {"status": "ok", "model_loaded": bool(model)}
