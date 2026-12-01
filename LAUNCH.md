# Lancement depuis WSL

## 1. Aller dans le répertoire projet

```bash
cd /mnt/d/DATA/2026-11-30_3D-Clustering/3D_Clustering
```

## 2. Télécharger les données (une seule fois)

```bash
curl -fL -o data_source/reviews.json.gz \
  https://snap.stanford.edu/data/amazon/productGraph/categoryFiles/reviews_Cell_Phones_and_Accessories_5.json.gz
gunzip -c data_source/reviews.json.gz > data_source/Cell_Phones_and_Accessories_5.json
rm data_source/reviews.json.gz
```

## 3. Démarrer les conteneurs

```bash
docker compose up -d --build
```

ClickHouse tourne dans un conteneur (rien à installer sur la machine) et crée automatiquement les tables via `init/`.

Le premier build du service `inference` télécharge le modèle BERT (~700 Mo) et l'exporte en ONNX : compter quelques minutes. Les builds suivants réutilisent le cache Docker.

## 4. Charger les données JSON

`load_data.py` lit le fichier JSON et remplit la table `amazon.reviews` en se connectant au conteneur ClickHouse (port 9000).
Seul le driver Python est à installer, dans un environnement virtuel :

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install clickhouse-driver
```

Puis lancer le script :

```bash
python scripts/load_data.py --limit 5000   # échantillon pour une démo
python scripts/load_data.py                # tout le fichier (~194 000 avis)
python scripts/load_data.py --truncate     # vide la table avant de recharger
```

Les DAG Airflow (http://localhost:8080) traitent ensuite les avis : `reviews_pipeline` prédit la note (BERT) dans `reviews_cleaned`, `kmeans_pipeline` calcule les clusters.

## 5. Tester l'API

Swagger UI : http://localhost:8010/docs

```bash
# Health check
curl http://localhost:8010/health

# 20 premières reviews
curl "http://localhost:8010/reviews?limit=20"

# Reviews d'un produit
curl "http://localhost:8010/reviews?asin=120401325X"

# Stats par produit (top 10 les plus reviewés)
curl "http://localhost:8010/products/stats?limit=10"

# Stats d'un produit spécifique
curl "http://localhost:8010/products/120401325X/stats"
```

Service d'inférence (Swagger : http://localhost:8001/docs) :

```bash
curl -X POST http://localhost:8001/predict \
  -H "Content-Type: application/json" \
  -d '{"texts": ["Great case, fits perfectly.", "Broke after two days."]}'
```

Frontend (visualisation 3D) : http://localhost:5173

## 6. Arrêter

```bash
docker compose down
# Pour supprimer aussi les données ClickHouse :
docker compose down -v
```
