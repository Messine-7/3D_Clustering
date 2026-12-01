FROM apache/airflow:2.9.2

# Dépendances ClickHouse + ML.
# La prédiction de note (BERT) est faite par le service inference/ :
# ni PyTorch ni transformers ne sont nécessaires ici.
RUN pip install --no-cache-dir \
    clickhouse-driver==0.2.9 \
    langdetect==1.0.9 \
    scikit-learn==1.5.0 \
    google-genai
