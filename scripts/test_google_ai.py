#!/usr/bin/env python3
"""
Teste la clé Google AI (Gemini) définie dans .env (alternative à Ollama, voir README)
Usage : python scripts/test_google_ai.py
"""

import os
import sys

# ── 1. Lecture du .env ────────────────────────────────────────────────────────
env_path = os.path.join(os.path.dirname(__file__), '..', '.env')
if not os.path.exists(env_path):
    print(f"[ERREUR] .env introuvable : {env_path}")
    sys.exit(1)

api_key = ''
with open(env_path) as f:
    for line in f:
        line = line.strip()
        if line.startswith('GOOGLE_AI'):
            api_key = line.split('=', 1)[1].strip().strip("'\"")
            break

if not api_key:
    print("[ERREUR] Clé GOOGLE_AI absente ou vide dans .env")
    sys.exit(1)

print(f"Clé lue  : {api_key[:6]}...{api_key[-4:]}  (longueur : {len(api_key)})")

# ── 2. Vérification du format ─────────────────────────────────────────────────
# Les clés Gemini valides commencent par "AIza" (39 caractères)
if not api_key.startswith('AIza'):
    print(
        f"[AVERTISSEMENT] La clé ne commence pas par 'AIza'.\n"
        f"  Format attendu : AIzaSy...  (39 chars)\n"
        f"  Clé actuelle  : {api_key[:10]}...\n"
        f"  Générez une nouvelle clé sur : https://aistudio.google.com/app/apikey"
    )

# ── 3. Import du package ──────────────────────────────────────────────────────
try:
    from google import genai
except ImportError:
    print("[ERREUR] Package manquant. Installez-le avec :")
    print("  pip install google-genai")
    sys.exit(1)

# ── 4. Appel API ──────────────────────────────────────────────────────────────
print("\nAppel à Gemini 2.5 Flash...")
try:
    client = genai.Client(api_key=api_key)
    resp = client.models.generate_content(
        model="gemini-2.5-flash", contents="Réponds uniquement par le mot 'OK'."
    )
    print(f"[OK] Réponse : {resp.text.strip()}")
    print("Clé valide — l'API est fonctionnelle.")
except Exception as e:
    print(f"[ERREUR] {type(e).__name__}: {e}")
    print("\nCauses fréquentes :")
    print("  - Clé invalide ou révoquée")
    print("  - Quota dépassé (vérifiez https://aistudio.google.com)")
    print("  - Modèle 'gemini-2.5-flash' non disponible dans votre région")
    sys.exit(1)
