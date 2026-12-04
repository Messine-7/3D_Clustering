#!/usr/bin/env python3
"""
Charge les avis Amazon (JSON Lines) dans la table ClickHouse amazon.reviews.

Usage :
    pip install clickhouse-driver
    python scripts/load_data.py                       # fichier par défaut, tout le fichier
    python scripts/load_data.py --limit 5000          # échantillon pour une démo rapide
    python scripts/load_data.py --skip 5000 --limit 5000  # les 5 000 avis suivants
    python scripts/load_data.py --truncate            # vide la table avant de charger
"""

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

from clickhouse_driver import Client

DEFAULT_FILE = Path(__file__).resolve().parent.parent / "data_source" / "Cell_Phones_and_Accessories_5.json"
COLUMNS = (
    "reviewerID", "asin", "reviewerName", "helpful", "reviewText",
    "overall", "summary", "reviewTime", "unixReviewTime",
)


def parse(line: str) -> dict:
    r = json.loads(line)
    return {
        "reviewerID": r["reviewerID"],
        "asin": r["asin"],
        "reviewerName": r.get("reviewerName") or "",
        "helpful": [int(x) for x in r.get("helpful") or [0, 0]],
        "reviewText": r.get("reviewText") or "",
        "overall": float(r["overall"]),
        "summary": r.get("summary") or "",
        "reviewTime": r.get("reviewTime") or "",
        "unixReviewTime": datetime.fromtimestamp(int(r["unixReviewTime"]), tz=timezone.utc).replace(tzinfo=None),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("file", nargs="?", type=Path, default=DEFAULT_FILE, help="fichier JSON Lines")
    parser.add_argument("--host", default="localhost")
    parser.add_argument("--port", type=int, default=9000)
    parser.add_argument("--batch-size", type=int, default=10_000)
    parser.add_argument("--limit", type=int, default=None, help="nombre maximum d'avis à charger")
    parser.add_argument("--skip", type=int, default=0, help="nombre d'avis du fichier à sauter avant de charger")
    parser.add_argument("--truncate", action="store_true", help="vider amazon.reviews avant le chargement")
    args = parser.parse_args()

    if not args.file.exists():
        print(f"[ERREUR] Fichier introuvable : {args.file}\nVoir la section « Données » du README.")
        return 1

    client = Client(host=args.host, port=args.port, database="amazon", user="default", password="")
    if args.truncate:
        client.execute("TRUNCATE TABLE reviews")
        print("Table amazon.reviews vidée.")

    insert = f"INSERT INTO reviews ({', '.join(COLUMNS)}) VALUES"
    batch, total, errors, skipped = [], 0, 0, 0
    with args.file.open(encoding="utf-8") as f:
        for line in f:
            if skipped < args.skip:
                skipped += line.strip() != ""
                continue
            if args.limit is not None and total + len(batch) >= args.limit:
                break
            if not line.strip():
                continue
            try:
                batch.append(parse(line))
            except (KeyError, ValueError) as e:
                errors += 1
                if errors <= 5:
                    print(f"Ligne ignorée : {e}")
                continue
            if len(batch) >= args.batch_size:
                client.execute(insert, batch)
                total += len(batch)
                batch.clear()
                print(f"  {total:,} avis chargés".replace(",", " "))
    if batch:
        client.execute(insert, batch)
        total += len(batch)

    print(f"Terminé : {total:,} avis chargés".replace(",", " ") + f", {errors} lignes ignorées.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
