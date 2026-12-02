"""
DAG: kmeans_pipeline (le nom est historique : le clustering n'est plus un K-Means)

Toutes les 10 min, regroupe les avis par sens, selon la méthode embeddings + UMAP +
HDBSCAN (celle de BERTopic), qui ne dépend ni de la langue ni du jeu de données :

1. embeddings : chaque avis devient un vecteur de sens (service inference, modèle
   multilingue). Les vecteurs sont gardés dans review_embeddings : seuls les
   nouveaux avis sont encodés à chaque run ;
2. UMAP 5D : réduction qui garde le voisinage local des avis ;
3. HDBSCAN : trouve seul le nombre de clusters et laisse les avis isolés en bruit
   (cluster -1) au lieu de les forcer dans un fourre-tout ;
4. mots-clés discriminants : mots plus fréquents dans le cluster que dans les
   autres (un mot présent partout, comme « phone », sort de lui-même, sans liste) ;
5. UMAP 3D : coordonnées de la vue 3D (table cluster_points) ;
6. LLM : synthèse et avis d'analyste par cluster (cluster_descriptions).

Met aussi à jour cat_neighborh dans reviews_cleaned (-1 = bruit).
"""

from airflow import DAG
from airflow.operators.python import PythonOperator
from datetime import datetime, timedelta

DEFAULT_ARGS = {"owner": "airflow", "retries": 0}

CH_CONN = dict(host="clickhouse", port=9000, database="amazon", user="default", password="")

TOP_WORDS = 25           # mots stockés pour le nuage de mots
PROMPT_WORDS = 10        # mots transmis au LLM

EMBED_BATCH = 200        # avis envoyés par appel à /embed
UMAP_NEIGHBORS = 15      # taille du voisinage local gardé par UMAP
CLUSTER_DIMS = 5         # dimensions de l'espace où HDBSCAN cherche les clusters
MIN_CLUSTER_SHARE = 0.015  # un cluster fait au moins 1,5 % des avis…
MIN_CLUSTER_FLOOR = 25     # …et au moins 25 avis
MIN_SAMPLES = 10           # densité exigée : plus haut = plus d'avis classés en bruit
MIN_MEMBERSHIP = 0.4      # confiance HDBSCAN minimale pour rester dans un cluster
MAX_CLUSTER_SHARE = 0.25   # un cluster plus gros est redécoupé : pas de cluster fourre-tout
VIEW_TARGET_WEIGHT = 0.5   # vue 3D : poids des clusters dans UMAP (0 = ignorés, 1 = dominants)


def run_kmeans(**_context):
    import os
    import random
    import time
    import numpy as np
    import requests
    from clickhouse_driver import Client
    from sklearn.cluster import HDBSCAN
    from sklearn.feature_extraction.text import CountVectorizer
    from collections import defaultdict

    inference_url = os.environ.get("INFERENCE_URL", "http://inference:8001").rstrip("/")
    client = Client(**CH_CONN)
    t_start = time.perf_counter()

    # Temps d'exécution de chaque run, affichés dans l'onglet Monitoring
    client.execute("""
        CREATE TABLE IF NOT EXISTS kmeans_runs (
            run_at      DateTime,
            n_reviews   UInt32,
            n_clusters  UInt8,
            llm_model   String,
            t_kmeans_ms UInt32,
            t_llm_ms    UInt32,
            t_total_ms  UInt32
        ) ENGINE = MergeTree() ORDER BY run_at
    """)
    client.execute("ALTER TABLE kmeans_runs ADD COLUMN IF NOT EXISTS t_embed_ms UInt32 DEFAULT 0")
    client.execute("ALTER TABLE kmeans_runs ADD COLUMN IF NOT EXISTS n_noise UInt32 DEFAULT 0")
    client.execute("ALTER TABLE kmeans_runs ADD COLUMN IF NOT EXISTS method String DEFAULT 'kmeans'")

    client.execute("""
        CREATE TABLE IF NOT EXISTS cluster_keywords (
            cluster_id UInt8,
            word       String,
            score      Float32
        ) ENGINE = ReplacingMergeTree()
        ORDER BY (cluster_id, word)
    """)
    client.execute("""
        CREATE TABLE IF NOT EXISTS review_embeddings (
            reviewerID     String,
            asin           String,
            unixReviewTime DateTime,
            model          String,
            embedding      Array(Float32)
        ) ENGINE = ReplacingMergeTree()
        ORDER BY (model, reviewerID, asin, unixReviewTime)
    """)

    rows = client.execute(
        "SELECT reviewerID, asin, reviewText, overall, overall_predict, unixReviewTime "
        "FROM reviews_cleaned WHERE reviewText != '' "
        # Ordre fixe : UMAP et HDBSCAN dépendent de l'ordre des avis, sans ORDER BY
        # deux runs sur les mêmes données pouvaient donner des clusters différents.
        "ORDER BY reviewerID, asin, unixReviewTime"
    )
    if len(rows) < MIN_CLUSTER_FLOOR * 2:
        print(f"Pas assez de données ({len(rows)} avis). Skip.")
        return
    texts = [r[2] for r in rows]

    # ── 1. Embeddings, avec cache ─────────────────────────────────────────
    t_embed_start = time.perf_counter()
    health = requests.get(f"{inference_url}/health", timeout=30).json()
    emb_model = health.get("embedding_model")
    if not emb_model:
        raise RuntimeError("Le service inference n'a pas de modèle d'embeddings (reconstruire l'image).")

    cached = {
        (r[0], r[1], r[2]): r[3]
        for r in client.execute(
            "SELECT reviewerID, asin, unixReviewTime, embedding FROM review_embeddings FINAL "
            "WHERE model = %(m)s", {"m": emb_model},
        )
    }
    keys = [(r[0], r[1], r[5]) for r in rows]
    missing = [i for i, k in enumerate(keys) if k not in cached]
    print(f"Embeddings : {len(rows) - len(missing)} en cache, {len(missing)} à calculer ({emb_model}).")
    for start in range(0, len(missing), EMBED_BATCH):
        chunk = missing[start:start + EMBED_BATCH]
        resp = requests.post(f"{inference_url}/embed", json={"texts": [texts[i] for i in chunk]}, timeout=600)
        resp.raise_for_status()
        vecs = resp.json()["embeddings"]
        client.execute(
            "INSERT INTO review_embeddings (reviewerID, asin, unixReviewTime, model, embedding) VALUES",
            [(*keys[i], emb_model, v) for i, v in zip(chunk, vecs)],
        )
        for i, v in zip(chunk, vecs):
            cached[keys[i]] = v
    E = np.asarray([cached[k] for k in keys], dtype=np.float32)
    t_embed_ms = int((time.perf_counter() - t_embed_start) * 1000)
    print(f"Embeddings prêts en {t_embed_ms / 1000:.1f} s : matrice {E.shape}.")

    t_cluster_start = time.perf_counter()

    def umap(n_components, min_dist, labels=None):
        payload = {"vectors": E.tolist(), "n_components": n_components,
                   "n_neighbors": UMAP_NEIGHBORS, "min_dist": min_dist, "metric": "cosine"}
        if labels is not None:
            payload.update(labels=[int(l) for l in labels], target_weight=VIEW_TARGET_WEIGHT)
        resp = requests.post(
            f"{inference_url}/umap",
            json=payload,
            timeout=900,
        )
        resp.raise_for_status()
        return np.asarray(resp.json()["coords"], dtype=np.float32)

    # ── 2-3. UMAP 5D puis HDBSCAN ─────────────────────────────────────────
    # min_dist = 0 : UMAP tasse les avis voisins, ce qui aide HDBSCAN à trouver des densités
    X_cluster = umap(CLUSTER_DIMS, 0.0)
    min_cluster_size = max(MIN_CLUSTER_FLOOR, int(len(rows) * MIN_CLUSTER_SHARE))
    hdb = HDBSCAN(
        min_cluster_size=min_cluster_size,
        min_samples=MIN_SAMPLES,
        cluster_selection_method="eom",
        # Sans plafond, « eom » garde parfois un cluster de 60 % des avis qui mêle
        # chargeurs, étuis et avis génériques : il est alors redécoupé.
        max_cluster_size=int(len(rows) * MAX_CLUSTER_SHARE),
    ).fit(X_cluster)
    # Rattachés de justesse : HDBSCAN relie un avis à un cluster de proche en proche,
    # si bien qu'un avis hors sujet (un compteur électrique dans le cluster iTorch)
    # peut y entrer par une chaîne de voisins. Sous MIN_MEMBERSHIP de confiance,
    # l'avis passe en bruit.
    raw_labels = np.where(hdb.probabilities_ < MIN_MEMBERSHIP, -1, hdb.labels_)
    n_weak = int(((hdb.labels_ >= 0) & (hdb.probabilities_ < MIN_MEMBERSHIP)).sum())
    print(f"{n_weak} avis rattachés de justesse passés en bruit (confiance < {MIN_MEMBERSHIP}).")

    # Numérotation par taille décroissante : le plus gros cluster est le 0
    sizes = defaultdict(int)
    for l in raw_labels:
        if l >= 0:
            sizes[int(l)] += 1
    if not sizes:
        print("HDBSCAN n'a trouvé aucun cluster. Skip.")
        return
    remap = {old: new for new, (old, _) in enumerate(sorted(sizes.items(), key=lambda kv: -kv[1]))}
    labels = np.asarray([remap.get(int(l), -1) for l in raw_labels])
    cluster_ids = sorted(remap.values())
    best_k = len(cluster_ids)
    n_noise = int((labels == -1).sum())
    print(f"HDBSCAN (taille min {min_cluster_size}) : {best_k} clusters, "
          f"{n_noise} avis en bruit ({n_noise / len(rows):.0%}).")

    # ── 4. Mots-clés discriminants ────────────────────────────────────────
    # Un mot représente un cluster s'il y est plus fréquent qu'ailleurs. Score :
    #   p(mot | cluster) × log( p(mot | cluster) / p(mot | autres clusters) )
    # (contribution du mot à la divergence de Kullback-Leibler entre le cluster et
    # le reste). Un mot présent partout au même rythme (« phone », « great ») a un
    # rapport proche de 1, donc un score nul : aucune liste de mots à maintenir.
    # Le c-TF-IDF classique de BERTopic, lui, laisse remonter ces mots fréquents.
    docs = [" ".join(texts[i] for i in np.flatnonzero(labels == cid)) for cid in cluster_ids]
    cv = CountVectorizer(stop_words="english", token_pattern=r"(?u)\b[^\W\d_]{3,}\b", min_df=1)
    counts = cv.fit_transform(docs).toarray().astype(np.float64)    # (clusters, mots)
    words = cv.get_feature_names_out()
    totals = counts.sum(axis=1, keepdims=True)
    alpha = 1.0                                                      # lissage des mots absents
    p_in = (counts + alpha) / (totals + alpha * counts.shape[1])
    rest = counts.sum(axis=0, keepdims=True) - counts
    p_out = (rest + alpha) / (rest.sum(axis=1, keepdims=True) + alpha * counts.shape[1])
    scores_all = p_in * np.log(p_in / p_out)
    scores_all[counts < 5] = 0                                       # mot trop rare dans le cluster

    keyword_rows = []
    for row_idx, cid in enumerate(cluster_ids):
        scores = scores_all[row_idx]
        for idx in scores.argsort()[-TOP_WORDS:][::-1]:
            if scores[idx] > 0:
                keyword_rows.append((cid, str(words[idx]), float(scores[idx])))

    client.execute("ALTER TABLE cluster_keywords DELETE WHERE 1=1 SETTINGS mutations_sync=1")
    if keyword_rows:
        client.execute("INSERT INTO cluster_keywords (cluster_id, word, score) VALUES", keyword_rows)
    print(f"{len(keyword_rows)} mots-clés stockés pour {best_k} clusters.")

    # ── 5. Coordonnées 3D pour le dashboard ───────────────────────────────
    # UMAP semi-supervisé : les avis d'un même cluster restent groupés dans la vue,
    # au lieu de former des îlots dispersés reliés par de longs traits.
    coords = umap(3, 0.1, labels)
    client.execute("DROP TABLE IF EXISTS cluster_points")
    client.execute("""
        CREATE TABLE cluster_points (
            reviewerID      String,
            asin            String,
            unixReviewTime  DateTime,
            cluster         Int16,
            x               Float32,
            y               Float32,
            z               Float32,
            overall         Float32,
            overall_predict UInt8,
            text            String
        ) ENGINE = MergeTree() ORDER BY (cluster, asin)
    """)
    point_rows = [
        (r[0], r[1], r[5], int(labels[i]),
         float(coords[i][0]), float(coords[i][1]), float(coords[i][2]),
         float(r[3]), int(r[4]), r[2][:80] + ("..." if len(r[2]) > 80 else ""))
        for i, r in enumerate(rows)
    ]
    client.execute(
        "INSERT INTO cluster_points (reviewerID, asin, unixReviewTime, cluster, x, y, z, "
        "overall, overall_predict, text) VALUES", point_rows
    )
    print(f"{len(point_rows)} points 3D stockés.")
    t_kmeans_ms = int((time.perf_counter() - t_cluster_start) * 1000)
    t_llm_ms = 0
    llm_used = ""

    # ── Descriptions IA par cluster (LLM local via Ollama, par défaut Gemma 4) ──
    # Serveur Ollama (local ou distant, LLM_BASE_URL dans .env),
    # appelé par son interface compatible OpenAI. Pour revenir à Gemini : décommenter
    # les lignes marquées « [Gemini] » et commenter celles marquées « [Gemma] ».
    client.execute("""
        CREATE TABLE IF NOT EXISTS cluster_descriptions (
            cluster_id UInt8,
            description String
        ) ENGINE = ReplacingMergeTree()
        ORDER BY cluster_id
    """)

    # [Gemini] api_key = os.environ.get("GOOGLE_AI", "").strip().strip("'\"")
    # [Gemini] if api_key:
    llm_base_url = os.environ.get("LLM_BASE_URL", "").strip().rstrip("/")  # [Gemma]
    llm_model = os.environ.get("LLM_MODEL", "gemma4:12b").strip()          # [Gemma]
    if llm_base_url:                                                       # [Gemma]
        t_llm_start = time.perf_counter()
        llm_used = llm_model
        try:
            # [Gemini] from google import genai
            # [Gemini] gemini_client = genai.Client(api_key=api_key)
            import requests  # [Gemma]

            def ask_llm(prompt: str) -> str:  # [Gemma]
                resp = requests.post(
                    f"{llm_base_url}/chat/completions",
                    json={
                        "model": llm_model,
                        "messages": [{"role": "user", "content": prompt}],
                        "temperature": 0.3,
                        "max_tokens": 400,
                        # Sans ça, gemma4 dépense ses tokens en raisonnement invisible
                        # et renvoie une réponse coupée ou vide.
                        "reasoning_effort": "none",
                    },
                    timeout=180,  # premier appel : chargement du modèle en VRAM (~15 s)
                )
                resp.raise_for_status()
                return resp.json()["choices"][0]["message"]["content"]

            keywords_by_cluster = defaultdict(list)
            for kcid, word, _score in keyword_rows:
                if len(keywords_by_cluster[kcid]) < PROMPT_WORDS:
                    keywords_by_cluster[kcid].append(word)

            description_rows = []
            for cid in cluster_ids:
                members = [rows[i] for i in range(len(rows)) if labels[i] == cid]
                if not members:
                    continue
                size = len(members)
                share = size / len(rows) * 100
                # Note prédite par BERT uniquement, calculée comme dans le panneau du
                # dashboard (avis prédits seulement) : le texte du LLM et le panneau
                # affichent la même note.
                predicted = [r for r in members if r[4] and r[4] > 0]
                n_pred = len(predicted) or 1
                avg_pred = sum(r[4] for r in predicted) / n_pred
                pct_low = sum(1 for r in predicted if r[4] <= 2) / n_pred * 100
                pct_high = sum(1 for r in predicted if r[4] >= 4) / n_pred * 100

                own_keywords = ", ".join(keywords_by_cluster.get(cid, [])) or "aucun"
                other_keywords = "\n".join(
                    f"- cluster {ocid} : {', '.join(words)}"
                    for ocid, words in sorted(keywords_by_cluster.items()) if ocid != cid
                ) or "- aucun autre cluster"

                pool = predicted or members
                sample = random.sample(pool, min(10, len(pool)))
                formatted = "\n".join(f'- [{int(r[4] or 0)}★] "{r[2][:300]}"' for r in sample)

                prompt = (
                    "Tu es analyste data. Un clustering sémantique (embeddings, UMAP, HDBSCAN) "
                    "a regroupé des avis Amazon "
                    "(catégorie téléphones et accessoires). Voici l'un des groupes.\n\n"
                    f"Cluster {cid} : {size} avis sur {len(rows)} ({share:.0f} %)\n"
                    f"Mots-clés distinctifs : {own_keywords}\n"
                    f"Note moyenne : {avg_pred:.1f}/5 "
                    f"({pct_low:.0f} % de 1-2★, {pct_high:.0f} % de 4-5★)\n"
                    "\n"
                    f"Mots-clés des autres clusters, pour comparer :\n{other_keywords}\n\n"
                    f"{len(sample)} avis tirés au hasard (note entre crochets) :\n{formatted}\n\n"
                    "Réponds en français, en texte brut sans markdown, en deux paragraphes "
                    "de 2 à 3 phrases chacun, 110 mots au total au plus. Commence le premier "
                    "paragraphe par « Synthèse : » et le second par « Avis : ».\n"
                    "Synthèse : de quoi parle ce groupe (produits, usages, thèmes récurrents).\n"
                    "Avis : le sentiment analysé (ce qui plaît, ce qui déçoit, l'intensité des "
                    "émotions exprimées), puis une ou deux pistes d'amélioration concrètes pour "
                    "la marque ou le vendeur, tirées des irritants cités dans les avis.\n"
                    "Ne parle pas de modèle de prédiction ni de note prédite. Si tu cites la "
                    f"note moyenne, écris exactement {avg_pred:.1f}/5. "
                    "Appuie-toi sur les chiffres et les avis fournis, n'invente rien."
                )
                try:
                    # [Gemini] resp = gemini_client.models.generate_content(model="gemini-2.5-flash", contents=prompt)
                    # [Gemini] description_rows.append((cid, resp.text.strip()))
                    # [Gemini] print(f"Cluster {cid} décrit par Gemini.")
                    text = ask_llm(prompt).strip()                           # [Gemma]
                    if text:                                                 # [Gemma]
                        description_rows.append((cid, text))                 # [Gemma]
                        print(f"Cluster {cid} décrit par {llm_model}.")      # [Gemma]
                    else:                                                    # [Gemma]
                        print(f"{llm_model} : réponse vide pour le cluster {cid}.")  # [Gemma]
                except Exception as e:
                    print(f"LLM erreur cluster {cid}: {e}")

            client.execute("ALTER TABLE cluster_descriptions DELETE WHERE 1=1 SETTINGS mutations_sync=1")
            if description_rows:
                client.execute(
                    "INSERT INTO cluster_descriptions (cluster_id, description) VALUES",
                    description_rows,
                )
        except Exception as e:
            print(f"LLM indisponible : {e}")
        t_llm_ms = int((time.perf_counter() - t_llm_start) * 1000)
        print(f"LLM : {t_llm_ms / 1000:.1f} s pour {best_k} clusters.")
    else:
        # [Gemini] print("GOOGLE_AI non défini, descriptions IA ignorées.")
        print("LLM_BASE_URL non défini, descriptions IA ignorées.")  # [Gemma]

    # ── Mise à jour de cat_neighborh (-1 = bruit ou avis vide) ───────────
    client.execute("ALTER TABLE reviews_cleaned UPDATE cat_neighborh = -1 WHERE 1 SETTINGS mutations_sync = 1")
    cluster_groups = defaultdict(list)
    for i, label in enumerate(labels):
        r = rows[i]
        cluster_groups[int(label)].append((r[0].replace("'", "''"), r[1].replace("'", "''"), r[5]))

    for cid, members in cluster_groups.items():
        if cid < 0:
            continue
        in_values = ", ".join(f"('{rid}', '{asin}', '{ts}')" for rid, asin, ts in members)
        client.execute(
            f"ALTER TABLE reviews_cleaned UPDATE cat_neighborh = {cid} "
            f"WHERE (reviewerID, asin, unixReviewTime) IN ({in_values}) "
            f"SETTINGS mutations_sync = 1"
        )
        print(f"Cluster {cid} → {len(members)} reviews mis à jour.")

    from datetime import timezone
    client.execute(
        "INSERT INTO kmeans_runs (run_at, n_reviews, n_clusters, llm_model, t_kmeans_ms, t_llm_ms, "
        "t_total_ms, t_embed_ms, n_noise, method) VALUES",
        [{
            "run_at":      datetime.now(timezone.utc).replace(tzinfo=None),
            "n_reviews":   len(rows),
            "n_clusters":  best_k,
            "llm_model":   llm_used,
            "t_kmeans_ms": t_kmeans_ms,
            "t_llm_ms":    t_llm_ms,
            "t_total_ms":  int((time.perf_counter() - t_start) * 1000),
            "t_embed_ms":  t_embed_ms,
            "n_noise":     n_noise,
            "method":      "umap_hdbscan",
        }],
    )
    print(f"Clustering terminé : {len(rows)} avis, {best_k} clusters, {n_noise} en bruit.")


with DAG(
    dag_id="kmeans_pipeline",
    default_args=DEFAULT_ARGS,
    schedule_interval="*/10 * * * *",
    start_date=datetime(2026, 1, 1),
    catchup=False,
    max_active_runs=1,
    tags=["amazon", "ml"],
) as dag:

    PythonOperator(
        task_id="run_kmeans",
        python_callable=run_kmeans,
        execution_timeout=timedelta(minutes=30),  # LLM : ~1 min 30 par cluster
    )
