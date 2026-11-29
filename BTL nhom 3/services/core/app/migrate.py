from pathlib import Path

from .database import connect


def migrate():
    migrations = Path(__file__).resolve().parents[1] / "migrations"
    with connect() as connection:
        connection.execute("SELECT pg_advisory_xact_lock(13001)")
        connection.execute("CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY)")
        applied = {row["version"] for row in connection.execute("SELECT version FROM schema_migrations")}
        for migration in sorted(migrations.glob("*.sql")):
            if migration.stem in applied:
                continue
            connection.execute(migration.read_text(encoding="utf-8"))
            connection.execute("INSERT INTO schema_migrations VALUES (%s)", (migration.stem,))
            print(f"Applied {migration.name}")


if __name__ == "__main__":
    migrate()
