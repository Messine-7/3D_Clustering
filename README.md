# Amazon Reviews Analytics

Analyse de sentiment et clustering d'avis clients Amazon, avec un LLM local qui **synthétise et juge chaque cluster**.

Un clustering de texte présenté en nuage de points 2D est dur à interpréter : on voit des taches de couleur et une liste de mots-clés, et le reste est laissé au lecteur. Ce projet propose trois niveaux de lecture pour chaque groupe d'avis :

1. **Une vue 3D interactive** des clusters (three.js, rendu allégé) : les avis d'un même cluster sont reliés en constellation, chaque cluster est titré par son mot dominant et la scène tourne lentement en continu et ne s'arrête que pendant un clic maintenu ou un glisser. Chaque cluster est arrondi le long de ses axes principaux, pour garder du volume sous tous les angles ;
2. **Un nuage de mots** par cluster : les mots plus fréquents dans le cluster que dans les autres ;
3. **L'avis d'un LLM** (Gemma 4 via Ollama, en local) qui reçoit les chiffres du cluster et des exemples d'avis, puis rend une *synthèse* (de quoi parle le groupe, quel sentiment domine) et un *avis d'analyste* (groupe cohérent ou fourre-tout, ce que révèlent les chiffres, une action concrète).

En parallèle, chaque avis est noté de 1 à 5 étoiles par un modèle BERT de sentiment, pour comparer **ce que disent les clients** à **la note qu'ils donnent**.

Tout tourne en local : BERT et le modèle d'embeddings sur le GPU (onnxruntime CUDA), le LLM sur le GPU via Ollama.

## Captures

![Vue 3D des clusters d'avis](docs/screenshots/topic-modeling-3d.png)

*Topic modeling 3D : 10 clusters trouvés par HDBSCAN sur 5 000 avis, chacun titré par son mot dominant.*

![Panneau d'un cluster : nuage de mots, synthèse et avis du LLM](docs/screenshots/cluster-panel.png)

*Un clic sur un cluster : nuage de mots distinctifs, puis la synthèse et l'avis d'analyste rédigés par le LLM.*

![Distribution des notes, langues et clusters les plus mal notés](docs/screenshots/distribution-treemap.png)

*Distribution des notes, langues, et treemap des clusters selon leur part d'avis notés 1 ou 2★.*

## Fonctionnalités

**Tableau de bord Data Analyst**
- Évolution mensuelle de la note donnée et de la note prédite
- Produits les mieux et les moins bien notés, distribution des notes, filtre par produit
- Clusters les plus mal notés : treemap de la part d'avis à 1-2★ (prédits) dans chaque cluster
- Répartition des langues
- Clusters en 3D en tête de page ; un clic sur un cluster ouvre son nuage de mots et l'analyse du LLM. Un volet repliable, à gauche, liste les clusters et permet de masquer les titres fléchés et l'avis affiché au survol d'une bulle ; les titres ne passent jamais par-dessus ce volet

**Tableau de bord Monitoring**
- Note réelle vs note prédite par BERT : par étoile, dans le temps, part de notes exactes et RMSE
- Temps de chaque étape du pipeline (fetch → détection de langue → BERT → insert), avec la date et l'heure locale de chaque run
- Device de BERT (GPU ou CPU) enregistré à chaque run : les temps moyens ne portent que sur le device actuel, pour ne pas mélanger des runs sur processeur et sur carte graphique
- État de la file : avis traités sur avis chargés, nombre en attente, ou « file vide » avec l'heure du dernier run. Un graphique qui ne bouge plus signale ainsi une file vide plutôt qu'une panne
- Temps du clustering : embeddings, UMAP + HDBSCAN et synthèse par le LLM

## Architecture

```mermaid
flowchart LR
  J["Avis Amazon<br/>JSON Lines"] -- scripts/load_data.py --> R[("ClickHouse<br/>reviews")]
  subgraph AF["Apache Airflow"]
    D1["reviews_pipeline<br/>toutes les 2 min"]
    D2["kmeans_pipeline<br/>toutes les 10 min"]
  end
  R --> D1
  D1 <-- "textes / notes 1 à 5" --> INF["Service d'inférence<br/>BERT + embeddings ONNX, UMAP"]
  D1 -- "langue, ratio d'utilité,<br/>note prédite (BERT)" --> C[("ClickHouse<br/>reviews_cleaned")]
  C --> D2
  D2 -- "embeddings + UMAP + HDBSCAN" --> K[("ClickHouse<br/>mots-clés + analyses")]
  D2 <-- "chiffres + exemples<br/>par cluster" --> L["LLM local<br/>Ollama · Gemma 4"]
  R & C & K --> API["FastAPI"]
  API --> F["React + Vite<br/>Data Analyst · Monitoring"]
```

| Brique | Rôle |
|---|---|
| **ClickHouse** | Base colonnaire : avis bruts, avis enrichis, métriques du pipeline, résultats du clustering |
| **Apache Airflow** | Orchestration des deux pipelines (LocalExecutor, métadonnées dans PostgreSQL) |
| **BERT** (`nlptown/bert-base-multilingual-uncased-sentiment`) exporté en **ONNX** | Note de 1 à 5 étoiles prédite pour chaque avis, servie par un service FastAPI + onnxruntime |
| **paraphrase-multilingual-MiniLM-L12-v2** exporté en **ONNX** | Embeddings multilingues des avis (vecteurs de sens, 384 dimensions), servis par le même service (`POST /embed`) |
| **UMAP** (umap-learn) | Réduction de dimension : 5D pour le clustering, 3D pour la vue (`POST /umap`) |
| **scikit-learn** | HDBSCAN (clustering par densité, nombre de clusters trouvé seul) et comptage des mots-clés |
| **Ollama + Gemma 4** | Synthèse et avis sur chaque cluster, via l'API compatible OpenAI (Gemini en alternative) |
| **FastAPI** | API de lecture pour les tableaux de bord |
| **React, Recharts, three.js** | Tableaux de bord et vue 3D |
| **Docker Compose** | Toute la stack en une commande |

## Pipelines

### `reviews_pipeline` — enrichissement en micro-lots
Toutes les 2 minutes, prend les 250 avis les plus anciens pas encore traités et :
- calcule le **ratio d'utilité** (votes utiles / votes totaux) ;
- **détecte la langue** (`langdetect`) ;
- **prédit la note** avec BERT, en appelant le service d'inférence ONNX (`POST /predict`). Le modèle y est chargé une seule fois au démarrage au lieu d'être rechargé à chaque exécution. Le titre de l'avis est répété devant le texte pour peser plus qu'un texte long et bruité ;
- écrit le résultat dans `reviews_cleaned` et le temps de chaque étape dans `pipeline_runs`, avec le device utilisé par BERT (`GPU` ou `CPU`, lu sur `/health` du service d'inférence).

Quand tous les avis chargés sont traités, le DAG s'arrête sans rien écrire : pour relancer le flux, il suffit de charger de nouveaux avis (voir [Lancement](#lancement)).

### `kmeans_pipeline` — clustering et analyse par LLM
Toutes les 10 minutes, la méthode embeddings + UMAP + HDBSCAN (celle de BERTopic), qui ne dépend ni de la langue ni du jeu de données :
- calcule l'**embedding** de chaque nouvel avis (service d'inférence) et le garde dans `review_embeddings` : seuls les nouveaux avis sont encodés ;
- réduit les embeddings à 5 dimensions avec **UMAP**, qui garde le voisinage local des avis ;
- regroupe avec **HDBSCAN** : le nombre de clusters est trouvé seul, et les avis isolés restent hors cluster (bruit) au lieu d'être forcés dans un fourre-tout ;
- extrait les **mots distinctifs** de chaque cluster : score p(mot | cluster) × log(p(mot | cluster) / p(mot | autres)). Un mot présent partout (« phone », « great ») a un score nul, sans liste de mots à maintenir ;
- calcule une projection **UMAP 3D** pour la vue (`cluster_points`) ;
- envoie au LLM, pour chaque cluster : taille, mots-clés (et ceux des autres clusters pour comparer), note moyenne prédite par BERT (la même que dans le tableau de bord), part d'avis négatifs et positifs, 50 avis tirés au hasard (300 caractères au plus chacun). Le LLM répond par une synthèse et un avis d'analyste ;
- met à jour le cluster de chaque avis.

## Démarrage

### Prérequis
- Docker et Docker Compose (testé sous WSL 2)
- Un GPU NVIDIA avec le [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/) pour le service d'inférence. Sans GPU : retirer le bloc `deploy` du service `inference` dans `docker-compose.yml`, le service bascule seul sur le CPU.
- Python 3.10+ sur l'hôte, pour le script de chargement
- [Ollama](https://ollama.com) avec un modèle, par exemple `ollama pull gemma4:12b`. Optionnel : sans LLM, le clustering tourne sans les analyses.

### Données
Le projet utilise le jeu **Amazon product data** de Julian McAuley (UCSD), version 2014, sous-ensemble *5-core* de la catégorie *Cell Phones and Accessories* (194 439 avis).
Depuis la racine du dépôt (le dossier qui contient `data_source/`) :
```bash
curl -fL -o data_source/reviews.json.gz \
  https://snap.stanford.edu/data/amazon/productGraph/categoryFiles/reviews_Cell_Phones_and_Accessories_5.json.gz
gunzip -c data_source/reviews.json.gz > data_source/Cell_Phones_and_Accessories_5.json
rm data_source/reviews.json.gz
```
Le fichier compressé fait 45 Mo, et environ 136 Mo une fois décompressé. La [page du jeu de données](https://cseweb.ucsd.edu/~jmcauley/datasets/amazon/links.html) liste les autres catégories et indique les articles à citer (He & McAuley, WWW 2016 ; McAuley et al., SIGIR 2015).

### Lancement
```bash
cp .env.example .env          # puis adapter LLM_BASE_URL si besoin
docker compose up -d --build

pip install clickhouse-driver
python scripts/load_data.py --limit 5000   # échantillon ; sans --limit pour tout charger
```

Pour ajouter des avis plus tard sans recharger ceux déjà en base, sauter les lignes déjà chargées :
```bash
python scripts/load_data.py --skip 5000 --limit 5000   # les avis 5 001 à 10 000 du fichier
```
Le DAG `reviews_pipeline` les prend en charge dès son passage suivant.

> **Premier lancement : prévoir du temps.** Le service d'inférence télécharge le modèle BERT depuis Hugging Face (environ 700 Mo) puis l'exporte en ONNX pendant le `docker build`. Selon la connexion, comptez de 5 à 15 minutes, et environ 1,1 Go pour l'image finale. Les builds suivants réutilisent le cache Docker et sont quasi immédiats.

| Service | URL |
|---|---|
| Tableaux de bord | http://localhost:5173 |
| API (Swagger) | http://localhost:8010/docs |
| Airflow | http://localhost:8080 (admin / mot de passe de `.env`) |
| Service d'inférence (Swagger) | http://localhost:8001/docs |
| ClickHouse (éditeur SQL) | http://localhost:8123/play (utilisateur `default`, sans mot de passe) |

Dans Airflow, activez `reviews_pipeline` et `kmeans_pipeline`. Les premiers résultats apparaissent après quelques minutes.

Pour vérifier le LLM : `python scripts/test_llm.py`.

### Configuration du LLM
Le LLM est appelé par l'API compatible OpenAI. Il suffit de changer `LLM_BASE_URL` et `LLM_MODEL` dans `.env` :
- Ollama sur la même machine : `http://host.docker.internal:11434/v1`
- Ollama sur une autre machine (par exemple un PC avec GPU joint par Tailscale) : `https://<machine>.<tailnet>.ts.net:11434/v1`
- Gemini à la place : `LLM_PROVIDER=gemini` et la clé `GOOGLE_AI` dans `.env` (modèle `gemini-2.5-flash`, modifiable par `GEMINI_MODEL`). Vérifier la clé avec `python scripts/test_google_ai.py`.

Avec Gemma 4, l'appel envoie `reasoning_effort: "none"` : sans ce réglage, le modèle consomme ses tokens en raisonnement et sa réponse arrive vide ou coupée.

## API

| Endpoint | Description |
|---|---|
| `GET /reviews` | Avis bruts, filtres par produit et par note |
| `GET /products/stats`, `/products/{asin}/stats` | Statistiques par produit |
| `GET /analytics/*` | Courbe de sentiment, meilleurs et pires produits, langues, distribution, métriques du pipeline (avec le device de BERT) |
| `GET /analytics/pipeline-queue` | État de la file : avis chargés, traités, en attente, dernier run |
| `GET /datascience/*` | Réel vs prédit, accuracy et RMSE, mots-clés et analyses des clusters, points 3D |

Exemples :
```bash
curl "http://localhost:8010/reviews?asin=120401325X&limit=5"
curl "http://localhost:8010/products/stats?limit=10"
curl -X POST http://localhost:8001/predict -H "Content-Type: application/json"   -d '{"texts": ["Great case, fits perfectly.", "Broke after two days."]}'
```

## Structure

```
airflow/        image Airflow + DAG (reviews_pipeline, kmeans_pipeline)
api/            API FastAPI
frontend/       React + Vite (tableaux de bord, vue 3D)
inference/      service d'inférence ONNX (note BERT, embeddings, UMAP ; modèles exportés au build)
init/           création des tables ClickHouse
scripts/        chargement des données, tests du LLM
data_source/    notebook d'exploration (données non versionnées)
```

## Limites et suites possibles
- **Débit** : 250 avis toutes les 2 minutes, c'est volontairement un flux simulé. Il faudrait environ 26 heures pour traiter tout le jeu de données. Sur GPU, BERT traite un lot en moins d'une seconde (environ 3 ms par avis, contre 50 à 80 ms sur CPU) : c'est la cadence du DAG qui limite, plus le modèle.
- **Service d'inférence ONNX** (`inference/`) : le modèle est exporté en ONNX à la première étape du `docker build` (qui télécharge le modèle, environ 700 Mo, depuis Hugging Face) ; l'image finale ne contient pas PyTorch. Une quantification int8 (`onnxruntime.quantization.quantize_dynamic`) pourrait encore diviser le temps d'inférence par deux environ, au prix d'une légère perte de précision.
- **UMAP et HDBSCAN** tournent sur le CPU (umap-learn, scikit-learn). Les passer sur le GPU demanderait RAPIDS cuML, une image de plusieurs Go.
- **Clustering** : il est recalculé sur tous les avis à chaque passage, de même que sa projection 3D (table `cluster_points`). C'est adapté à une démonstration, pas à des millions d'avis.
- **Sécurité** : les identifiants par défaut (Airflow, ClickHouse sans mot de passe) sont prévus pour un usage local uniquement ; les ports sont publiés sur `127.0.0.1`.

## Licence

Code sous licence [MIT](LICENSE). Les données Amazon n'en font pas partie : elles restent soumises aux conditions de leurs auteurs (voir [Données](#données)).
