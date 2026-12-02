FROM apache/airflow:2.9.2

# Dépendances ClickHouse + ML (HDBSCAN, mots-clés).
# BERT, les embeddings et UMAP sont servis par le service inference/ :
# ni PyTorch ni transformers ne sont nécessaires ici.
# google-genai ne sert que si LLM_PROVIDER=gemini.
RUN pip install --no-cache-dir \
    clickhouse-driver==0.2.9 \
    langdetect==1.0.9 \
    scikit-learn==1.5.0 \
    "google-genai>=1.0,<2"
