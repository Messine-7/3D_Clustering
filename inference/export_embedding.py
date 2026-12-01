"""
Exporte le modèle d'embeddings multilingue en ONNX dans EMB_DIR.
Exécuté une seule fois, au docker build (voir Dockerfile), dans une étape à part
de l'export BERT pour que celui-ci reste en cache.

paraphrase-multilingual-MiniLM-L12-v2 : 50+ langues, vecteurs de 384 dimensions.
Deux avis de même sens ont des vecteurs proches, même sans mot en commun et même
dans deux langues différentes. Le pooling (moyenne des tokens) est fait par app.py.
"""
import os
from pathlib import Path

from optimum.exporters.onnx import main_export
from transformers import AutoTokenizer

MODEL_NAME = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"
EMB_DIR = Path(os.getenv("EMB_DIR", "models/embedding_onnx"))

EMB_DIR.mkdir(parents=True, exist_ok=True)
print(f"Export de {MODEL_NAME} vers {EMB_DIR}")
# library_name="transformers" : export du seul encodeur, sans dépendre de sentence-transformers
main_export(MODEL_NAME, output=EMB_DIR, task="feature-extraction", library_name="transformers")
AutoTokenizer.from_pretrained(MODEL_NAME).save_pretrained(EMB_DIR)
(EMB_DIR / "MODEL_NAME").write_text(MODEL_NAME, encoding="utf-8")
print("Export terminé.")
