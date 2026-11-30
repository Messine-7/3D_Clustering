# Lancement depuis WSL

## 1. Aller dans le répertoire projet

```bash
cd /mnt/d/Documents/DATA/2026-06-13_Amazon-review
```

## 2. Démarrer les conteneurs

```bash
docker compose up -d --build
```

ClickHouse démarre et crée automatiquement la table via `init/01_create_table.sql`.

## 3. Charger les données JSON

Installer le driver Python si besoin :

```bash
pip install clickhouse-driver
```

Puis lancer le script :

```bash
python scripts/load_data.py
```

## 4. Tester l'API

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

## 5. Arrêter

```bash
docker compose down
# Pour supprimer aussi les données ClickHouse :
docker compose down -v
```
