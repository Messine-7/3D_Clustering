FROM apache/airflow:2.9.2

# Dépendances NLP + ClickHouse + ML
RUN pip install --no-cache-dir \
    clickhouse-driver==0.2.9 \
    langdetect==1.0.9 \
    transformers==4.40.0 \
    scikit-learn==1.5.0 \
    google-genai

# PyTorch CPU uniquement (évite 2 Go de CUDA inutile)
RUN pip install --no-cache-dir \
    torch --index-url https://download.pytorch.org/whl/cpu

ENV HF_HOME=/opt/airflow/bert_models
