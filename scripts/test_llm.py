#!/usr/bin/env python3
"""
Vérifie que le LLM configuré dans .env (LLM_BASE_URL, LLM_MODEL) répond.
Usage : python scripts/test_llm.py
"""

import json
import os
import sys
import time
import urllib.request

env_path = os.path.join(os.path.dirname(__file__), "..", ".env")
env = {}
if os.path.exists(env_path):
    with open(env_path, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                key, value = line.split("=", 1)
                env[key.strip()] = value.strip().strip("'\"")

base_url = os.environ.get("LLM_BASE_URL", env.get("LLM_BASE_URL", "")).rstrip("/")
model = os.environ.get("LLM_MODEL", env.get("LLM_MODEL", "gemma4:12b"))
if not base_url:
    print("[ERREUR] LLM_BASE_URL absent (.env ou variable d'environnement).")
    sys.exit(1)
# Depuis l'hôte, host.docker.internal n'existe pas forcément : on vise localhost
base_url = base_url.replace("host.docker.internal", "localhost")

print(f"Serveur : {base_url}\nModèle  : {model}\n")
payload = {
    "model": model,
    "messages": [{"role": "user", "content": "Réponds uniquement par le mot OK."}],
    "temperature": 0,
    "max_tokens": 20,
    "reasoning_effort": "none",  # évite qu'un modèle à raisonnement (gemma4) réponde vide
}
req = urllib.request.Request(
    f"{base_url}/chat/completions",
    data=json.dumps(payload).encode(),
    headers={"Content-Type": "application/json"},
)
t0 = time.perf_counter()
try:
    with urllib.request.urlopen(req, timeout=180) as resp:
        data = json.load(resp)
except Exception as e:
    print(f"[ERREUR] {type(e).__name__}: {e}")
    sys.exit(1)
text = data["choices"][0]["message"]["content"].strip()
print(f"[OK] Réponse en {time.perf_counter() - t0:.1f} s : {text!r}")
