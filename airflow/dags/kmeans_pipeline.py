"""
DAG: kmeans_pipeline
Toutes les 10 min, sélectionne k optimal par score de silhouette (k=2..8),
entraîne un K-Means, stocke les top mots par cluster dans cluster_keywords,
projette les avis en 3D (TruncatedSVD sur la même matrice TF-IDF que le K-Means,
table cluster_points), fait synthétiser et juger chaque cluster par un LLM
(cluster_descriptions) et met à jour cat_neighborh dans reviews_cleaned.
"""

from airflow import DAG
from airflow.operators.python import PythonOperator
from datetime import datetime, timedelta

DEFAULT_ARGS = {"owner": "airflow", "retries": 0}

CH_CONN = dict(host="clickhouse", port=9000, database="amazon", user="default", password="")

MAX_TFIDF_FEATURES = 1000
K_MIN, K_MAX = 2, 8
TOP_WORDS = 25           # mots stockés pour le nuage de mots
PROMPT_WORDS = 10        # mots transmis au LLM


def run_kmeans(**_context):
    import os
    import random
    import time
    import numpy as np
    from clickhouse_driver import Client
    from sklearn.feature_extraction.text import TfidfVectorizer
    from sklearn.cluster import KMeans
    from sklearn.decomposition import TruncatedSVD
    from sklearn.metrics import silhouette_score
    from collections import defaultdict

    client = Client(**CH_CONN)
    t_start = time.perf_counter()

    # Temps d'exécution de chaque run (K-Means et LLM), affichés dans le dashboard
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

    client.execute("""
        CREATE TABLE IF NOT EXISTS cluster_keywords (
            cluster_id UInt8,
            word       String,
            score      Float32
        ) ENGINE = ReplacingMergeTree()
        ORDER BY (cluster_id, word)
    """)

    rows = client.execute(
        "SELECT reviewerID, asin, reviewText, overall, overall_predict, unixReviewTime FROM reviews_cleaned"
    )
    if not rows:
        print("reviews_cleaned est vide. Skip.")
        return
    if len(rows) < K_MIN * 2:
        print(f"Pas assez de données ({len(rows)} lignes). Skip.")
        return

    texts = [r[2] for r in rows]
    vectorizer = TfidfVectorizer(
        max_features=MAX_TFIDF_FEATURES, stop_words="english", min_df=1, max_df=0.95
    )
    X = vectorizer.fit_transform(texts)
    feature_names = vectorizer.get_feature_names_out()

    # ── Sélection de k par silhouette ─────────────────────────────────────
    k_max = min(K_MAX, len(rows) // 2)

    km0 = KMeans(n_clusters=K_MIN, random_state=42, n_init=5, max_iter=100)
    best_labels = km0.fit_predict(X)
    best_score = silhouette_score(X, best_labels, sample_size=min(500, len(rows)), random_state=42)
    best_k = K_MIN
    print(f"  k={K_MIN} → silhouette={best_score:.4f}")

    for k in range(K_MIN + 1, k_max + 1):
        km = KMeans(n_clusters=k, random_state=42, n_init=5, max_iter=100)
        lbls = km.fit_predict(X)
        score = silhouette_score(X, lbls, sample_size=min(500, len(rows)), random_state=42)
        print(f"  k={k} → silhouette={score:.4f}")
        if score > best_score:
            best_score, best_k, best_labels = score, k, lbls

    print(f"k optimal : {best_k} (silhouette={best_score:.4f})")
    labels = best_labels

    # ── Top mots par cluster (centroïde TF-IDF) ───────────────────────────
    keyword_rows = []
    for cid in range(best_k):
        mask = labels == cid
        if not mask.any():
            continue
        centroid = np.asarray(X[mask].mean(axis=0)).flatten()
        for idx in centroid.argsort()[-TOP_WORDS:][::-1]:
            keyword_rows.append((cid, feature_names[idx], float(centroid[idx])))

    client.execute("ALTER TABLE cluster_keywords DELETE WHERE 1=1 SETTINGS mutations_sync=1")
    if keyword_rows:
        client.execute(
            "INSERT INTO cluster_keywords (cluster_id, word, score) VALUES", keyword_rows
        )
    print(f"{len(keyword_rows)} mots-clés stockés pour {best_k} clusters.")

    # ── Coordonnées 3D pour le dashboard ──────────────────────────────────
    # Projection de la matrice TF-IDF utilisée par le K-Means sur ses 3 axes
    # principaux : la vue 3D montre l'espace même dans lequel les clusters ont été formés.
    client.execute("""
        CREATE TABLE IF NOT EXISTS cluster_points (
            reviewerID      String,
            asin            String,
            unixReviewTime  DateTime,
            cluster         UInt8,
            x               Float32,
            y               Float32,
            z               Float32,
            overall         Float32,
            overall_predict UInt8,
            text            String
        ) ENGINE = MergeTree() ORDER BY (cluster, asin)
    """)
    n_comp = min(3, X.shape[1] - 1, X.shape[0] - 1)
    coords = TruncatedSVD(n_components=n_comp, random_state=42).fit_transform(X)
    if n_comp < 3:
        coords = np.hstack([coords, np.zeros((coords.shape[0], 3 - n_comp))])
    point_rows = [
        (r[0], r[1], r[5], int(labels[i]),
         float(coords[i][0]), float(coords[i][1]), float(coords[i][2]),
         float(r[3]), int(r[4]), r[2][:80] + ("..." if len(r[2]) > 80 else ""))
        for i, r in enumerate(rows) if r[2]
    ]
    client.execute("TRUNCATE TABLE cluster_points")
    client.execute(
        "INSERT INTO cluster_points (reviewerID, asin, unixReviewTime, cluster, x, y, z, "
        "overall, overall_predict, text) VALUES", point_rows
    )
    print(f"{len(point_rows)} points 3D stockés.")
    t_kmeans_ms = int((time.perf_counter() - t_start) * 1000)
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
            for cid in range(best_k):
                members = [rows[i] for i in range(len(rows)) if labels[i] == cid]
                if not members:
                    continue
                size = len(members)
                share = size / len(rows) * 100
                avg_real = sum(r[3] for r in members) / size
                pct_low = sum(1 for r in members if r[3] <= 2) / size * 100
                pct_high = sum(1 for r in members if r[3] >= 4) / size * 100

                own_keywords = ", ".join(keywords_by_cluster.get(cid, [])) or "aucun"
                other_keywords = "\n".join(
                    f"- cluster {ocid} : {', '.join(words)}"
                    for ocid, words in sorted(keywords_by_cluster.items()) if ocid != cid
                ) or "- aucun autre cluster"

                sample = random.sample(members, min(10, size))
                formatted = "\n".join(f'- [{int(r[3])}★] "{r[2][:300]}"' for r in sample)

                prompt = (
                    "Tu es analyste data. Un K-Means sur TF-IDF a regroupé des avis Amazon "
                    "(catégorie téléphones et accessoires). Voici l'un des groupes.\n\n"
                    f"Cluster {cid} : {size} avis sur {len(rows)} ({share:.0f} %)\n"
                    f"Mots-clés TF-IDF : {own_keywords}\n"
                    f"Note moyenne donnée par les clients : {avg_real:.2f}/5 "
                    f"({pct_low:.0f} % de 1-2★, {pct_high:.0f} % de 4-5★)\n"
                    "\n"
                    f"Mots-clés des autres clusters, pour comparer :\n{other_keywords}\n\n"
                    f"{len(sample)} avis tirés au hasard (note donnée entre crochets) :\n{formatted}\n\n"
                    "Réponds en français, en texte brut sans markdown, en deux paragraphes "
                    "de 2 à 3 phrases chacun, 110 mots au total au plus. Commence le premier "
                    "paragraphe par « Synthèse : » et le second par « Avis : ».\n"
                    "Synthèse : de quoi parle ce groupe (produits, usages, thèmes récurrents).\n"
                    "Avis : le sentiment analysé (ce qui plaît, ce qui déçoit, l'intensité des "
                    "émotions exprimées), puis une ou deux pistes d'amélioration concrètes pour "
                    "la marque ou le vendeur, tirées des irritants cités dans les avis.\n"
                    "Ne parle pas de modèle de prédiction ni de note prédite. "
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

    # ── Mise à jour de cat_neighborh ──────────────────────────────────────
    cluster_groups = defaultdict(list)
    for i, label in enumerate(labels):
        r = rows[i]
        cluster_groups[int(label)].append((r[0].replace("'", "''"), r[1].replace("'", "''"), r[5]))

    for cid, members in cluster_groups.items():
        in_values = ", ".join(f"('{rid}', '{asin}', '{ts}')" for rid, asin, ts in members)
        client.execute(
            f"ALTER TABLE reviews_cleaned UPDATE cat_neighborh = {cid} "
            f"WHERE (reviewerID, asin, unixReviewTime) IN ({in_values}) "
            f"SETTINGS mutations_sync = 1"
        )
        print(f"Cluster {cid} → {len(members)} reviews mis à jour.")

    from datetime import timezone
    client.execute(
        "INSERT INTO kmeans_runs (run_at, n_reviews, n_clusters, llm_model, t_kmeans_ms, t_llm_ms, t_total_ms) VALUES",
        [{
            "run_at":      datetime.now(timezone.utc).replace(tzinfo=None),
            "n_reviews":   len(rows),
            "n_clusters":  best_k,
            "llm_model":   llm_used,
            "t_kmeans_ms": t_kmeans_ms,
            "t_llm_ms":    t_llm_ms,
            "t_total_ms":  int((time.perf_counter() - t_start) * 1000),
        }],
    )
    print(f"K-Means terminé : {len(rows)} reviews en {best_k} clusters.")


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
