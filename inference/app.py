"""
Service d'inférence, modèles chargés une seule fois au démarrage et gardés en mémoire,
exécutés avec onnxruntime, sans PyTorch :

- /predict : note de 1 à 5 étoiles (nlptown/bert-base-multilingual-uncased-sentiment,
  voir export_model.py) ; appelé par le DAG reviews_pipeline ;
- /embed   : vecteur de sens de chaque avis (paraphrase-multilingual-MiniLM-L12-v2,
  voir export_embedding.py) ; appelé par le DAG kmeans_pipeline ;
- /umap    : réduction de dimension UMAP des embeddings (clustering et vue 3D).

BERT et l'embedder tournent sur le GPU (CUDAExecutionProvider) quand il est visible,
sinon sur le CPU. UMAP reste sur le CPU (umap-learn).
"""
import json
import logging
import os
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import List, Optional

import numpy as np
import onnxruntime as ort
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field
from transformers import AutoTokenizer

log = logging.getLogger("inference")
logging.basicConfig(level=logging.INFO)

MODEL_DIR = Path(os.getenv("MODEL_DIR", "/app/models/sentiment_onnx"))
EMB_DIR = Path(os.getenv("EMB_DIR", "/app/models/embedding_onnx"))
EMB_MAX_LENGTH = 256  # au-delà, le sens d'un avis est déjà capté
BATCH_SIZE = int(os.getenv("BATCH_SIZE", "16"))
MAX_LENGTH = 512  # limite de BERT, en tokens

# Remplis au démarrage, gardés chauds pendant toute la vie du process
model: dict = {}
embedder: dict = {}

# GPU si disponible : charge les bibliothèques CUDA / cuDNN installées par pip, puis
# vérifie que le provider CUDA est bien proposé. USE_GPU=0 force le CPU.
USE_GPU = os.getenv("USE_GPU", "1") != "0"
if USE_GPU and hasattr(ort, "preload_dlls"):
    try:
        ort.preload_dlls()
    except Exception as e:  # pas de GPU ou bibliothèques absentes : on reste sur le CPU
        log.warning("Bibliothèques CUDA non chargées : %s", e)
PROVIDERS = (
    ["CUDAExecutionProvider", "CPUExecutionProvider"]
    if USE_GPU and "CUDAExecutionProvider" in ort.get_available_providers()
    else ["CPUExecutionProvider"]
)


def _session(path: Path) -> ort.InferenceSession:
    s = ort.InferenceSession(str(path), providers=PROVIDERS)
    log.info("%s chargé sur %s", path.parent.name, s.get_providers()[0])
    return s


def _softmax(logits: np.ndarray) -> np.ndarray:
    e = np.exp(logits - logits.max(axis=1, keepdims=True))
    return e / e.sum(axis=1, keepdims=True)


@asynccontextmanager
async def lifespan(app: FastAPI):
    log.info("Chargement du modèle ONNX depuis %s", MODEL_DIR)
    t0 = time.perf_counter()
    session = _session(MODEL_DIR / "model.onnx")
    config = json.loads((MODEL_DIR / "config.json").read_text(encoding="utf-8"))
    model.update(
        session=session,
        tokenizer=AutoTokenizer.from_pretrained(MODEL_DIR),
        input_names={i.name for i in session.get_inputs()},
        # {0: "1 star", 1: "2 stars", …, 4: "5 stars"}
        id2label={int(k): v for k, v in config["id2label"].items()},
    )
    log.info("Modèle de sentiment prêt en %.1f s.", time.perf_counter() - t0)

    if (EMB_DIR / "model.onnx").exists():
        t0 = time.perf_counter()
        session = _session(EMB_DIR / "model.onnx")
        embedder.update(
            session=session,
            tokenizer=AutoTokenizer.from_pretrained(EMB_DIR),
            input_names={i.name for i in session.get_inputs()},
            name=(EMB_DIR / "MODEL_NAME").read_text(encoding="utf-8").strip(),
        )
        log.info("Modèle d'embeddings %s prêt en %.1f s.", embedder["name"], time.perf_counter() - t0)
    else:
        log.warning("Pas de modèle d'embeddings dans %s : /embed indisponible.", EMB_DIR)
    yield
    model.clear()
    embedder.clear()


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


class EmbedResponse(BaseModel):
    model: str
    embeddings: List[List[float]]  # vecteurs normalisés (norme 1) : cosinus = produit scalaire
    inference_ms: float


@app.post("/embed", response_model=EmbedResponse)
def embed(req: PredictRequest):
    if not embedder:
        raise HTTPException(status_code=503, detail="Modèle d'embeddings non chargé")
    session, tokenizer = embedder["session"], embedder["tokenizer"]

    t0 = time.perf_counter()
    out: List[List[float]] = []
    for start in range(0, len(req.texts), BATCH_SIZE):
        chunk = req.texts[start:start + BATCH_SIZE]
        enc = tokenizer(chunk, padding=True, truncation=True, max_length=EMB_MAX_LENGTH, return_tensors="np")
        feeds = {k: v.astype(np.int64) for k, v in enc.items() if k in embedder["input_names"]}
        tokens = session.run(None, feeds)[0]                      # (batch, tokens, 384)
        # Moyenne des tokens réels (pas du padding), puis normalisation
        mask = enc["attention_mask"][..., None].astype(np.float32)
        vec = (tokens * mask).sum(axis=1) / np.clip(mask.sum(axis=1), 1e-9, None)
        vec /= np.clip(np.linalg.norm(vec, axis=1, keepdims=True), 1e-9, None)
        out.extend(np.round(vec, 5).tolist())
    elapsed = (time.perf_counter() - t0) * 1000
    return EmbedResponse(model=embedder["name"], embeddings=out, inference_ms=round(elapsed, 1))


class UmapRequest(BaseModel):
    vectors: List[List[float]] = Field(..., min_length=3)
    n_components: int = Field(3, ge=2, le=50)
    n_neighbors: int = Field(15, ge=2, le=200)
    min_dist: float = Field(0.1, ge=0.0, le=1.0)
    metric: str = "cosine"
    random_state: int = 42
    # UMAP semi-supervisé : les étiquettes de cluster (-1 = non étiqueté) rapprochent
    # les avis d'un même cluster. Utile pour la vue, jamais pour trouver les clusters.
    labels: Optional[List[int]] = None
    target_weight: float = Field(0.5, ge=0.0, le=1.0)


class UmapResponse(BaseModel):
    coords: List[List[float]]
    elapsed_ms: float


@app.post("/umap", response_model=UmapResponse)
def umap_reduce(req: UmapRequest):
    import umap  # import tardif : numba compile au premier appel, pas au démarrage

    t0 = time.perf_counter()
    X = np.asarray(req.vectors, dtype=np.float32)
    reducer = umap.UMAP(
        n_components=req.n_components,
        n_neighbors=min(req.n_neighbors, len(X) - 1),
        min_dist=req.min_dist,
        metric=req.metric,
        random_state=req.random_state,   # résultat reproductible d'un run à l'autre
        target_weight=req.target_weight,
    )
    if req.labels is not None:
        if len(req.labels) != len(X):
            raise HTTPException(status_code=422, detail="labels et vectors n'ont pas la même longueur")
        coords = reducer.fit_transform(X, y=np.asarray(req.labels))
    else:
        coords = reducer.fit_transform(X)
    elapsed = (time.perf_counter() - t0) * 1000
    return UmapResponse(coords=np.round(coords, 5).tolist(), elapsed_ms=round(elapsed, 1))


@app.get("/health")
def health():
    return {
        "status": "ok",
        "model_loaded": bool(model),
        "embedding_model": embedder.get("name"),
        # Provider réellement utilisé par chaque modèle (CUDAExecutionProvider = GPU)
        "sentiment_device": model["session"].get_providers()[0] if model else None,
        "embedding_device": embedder["session"].get_providers()[0] if embedder else None,
    }
