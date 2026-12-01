# ── Étape 1 : export du modèle en ONNX (PyTorch n'est nécessaire qu'ici) ──────
FROM python:3.12-slim AS export

WORKDIR /build

# PyTorch CPU uniquement (évite 2 Go de CUDA inutile)
RUN pip install --no-cache-dir torch==2.3.1 --index-url https://download.pytorch.org/whl/cpu

COPY requirements-export.txt .
RUN pip install --no-cache-dir -r requirements-export.txt

COPY export_model.py .
ENV MODEL_DIR=/build/models/sentiment_onnx
RUN python export_model.py

# ── Étape 2 : service d'inférence, sans PyTorch ──────────────────────────────
FROM python:3.12-slim

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

ENV MODEL_DIR=/app/models/sentiment_onnx
COPY --from=export /build/models/sentiment_onnx ${MODEL_DIR}
COPY app.py .

EXPOSE 8001
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8001"]
