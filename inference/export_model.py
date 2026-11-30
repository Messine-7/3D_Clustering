"""
Exporte lxyuan/distilbert-base-multilingual-cased-sentiments-student
en ONNX dans MODEL_DIR. Exécuté une seule fois au docker build.
"""
import os
from pathlib import Path
from optimum.onnxruntime import ORTModelForSequenceClassification
from transformers import AutoTokenizer

MODEL_NAME = "lxyuan/distilbert-base-multilingual-cased-sentiments-student"
MODEL_DIR = Path(os.getenv("MODEL_DIR", "models/sentiment_onnx"))

MODEL_DIR.mkdir(parents=True, exist_ok=True)
print(f"Export de {MODEL_NAME} vers {MODEL_DIR}")
model = ORTModelForSequenceClassification.from_pretrained(MODEL_NAME, export=True)
tokenizer = AutoTokenizer.from_pretrained(MODEL_NAME)
model.save_pretrained(MODEL_DIR)
tokenizer.save_pretrained(MODEL_DIR)
print("Export terminé.")
