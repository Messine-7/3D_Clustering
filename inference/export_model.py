"""
Exporte nlptown/bert-base-multilingual-uncased-sentiment en ONNX dans MODEL_DIR.
Exécuté une seule fois, à la première étape du docker build (voir Dockerfile).

Le modèle classe un texte en 5 classes « 1 star » … « 5 stars » :
la note prédite se lit directement, sans conversion.

Hors Docker :
    pip install -r requirements-export.txt
    python export_model.py
"""
import os
from pathlib import Path

from optimum.exporters.onnx import main_export
from transformers import AutoTokenizer

MODEL_NAME = "nlptown/bert-base-multilingual-uncased-sentiment"
MODEL_DIR = Path(os.getenv("MODEL_DIR", "models/sentiment_onnx"))

MODEL_DIR.mkdir(parents=True, exist_ok=True)
print(f"Export de {MODEL_NAME} vers {MODEL_DIR}")
main_export(MODEL_NAME, output=MODEL_DIR, task="text-classification")
AutoTokenizer.from_pretrained(MODEL_NAME).save_pretrained(MODEL_DIR)
print("Export terminé.")
