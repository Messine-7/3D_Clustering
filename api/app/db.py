import os
from typing import Iterator

from clickhouse_driver import Client


def get_client() -> Iterator[Client]:
    """Dépendance FastAPI : une connexion ClickHouse par requête, fermée à la fin.

    clickhouse_driver.Client n'est pas thread-safe : on n'en partage pas un entre
    les requêtes, servies en parallèle par le pool de threads de FastAPI.
    """
    client = Client(
        host=os.getenv("CLICKHOUSE_HOST", "localhost"),
        port=int(os.getenv("CLICKHOUSE_PORT", "9000")),
        database=os.getenv("CLICKHOUSE_DB", "amazon"),
        user=os.getenv("CLICKHOUSE_USER", "default"),
        password=os.getenv("CLICKHOUSE_PASSWORD", ""),
    )
    try:
        yield client
    finally:
        client.disconnect()
