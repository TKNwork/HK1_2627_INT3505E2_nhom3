"""Verify the same outbox snapshot rules during upgrade and live changes."""
from datetime import datetime, timedelta, timezone

import pytest

from test_core_storage_postgres import CORE, chat, create_reminder, create_run, storage
from app import migrate


@pytest.mark.parametrize("baseline", ["004", "005"])
def test_backfill_future_active_versions_once(storage, baseline):
    def apply_sql(connection, path):
        connection.execute(path.read_text(encoding="utf-8"))
        connection.execute("INSERT INTO schema_migrations VALUES (%s)", (path.stem,))

    future = datetime.now(timezone.utc) + timedelta(days=2)
    with storage() as connection:
        connection.execute("CREATE TABLE schema_migrations (version text PRIMARY KEY)")
        for path in sorted((CORE / "migrations").glob("00[1-4]_*.sql")):
            apply_sql(connection, path)
        owner, room, message = chat(connection)

        def make_reminder(key, **fields):
            run = create_run(connection, owner, room, message, key=key)
            return create_reminder(connection, room, run, **fields)["id"]

        created = make_reminder("legacy-v1", starts_at=future)
        updated = make_reminder("legacy-v3", starts_at=future, version=3)
        make_reminder("past-notification", starts_at=datetime.now(timezone.utc) + timedelta(minutes=5))
        make_reminder("cancelled", starts_at=future, status="cancelled")
        existing = None
        if baseline == "005":
            apply_sql(connection, CORE / "migrations/005_reminder_outbox.sql")
            existing_id = make_reminder("already-in-outbox", starts_at=future)
            existing = connection.execute(
                "UPDATE reminder_outbox SET published_at=now() WHERE reminder_id=%s RETURNING *",
                (existing_id,),
            ).fetchone()

    migrate.migrate()
    migrate.migrate()
    with storage() as connection:
        rows = {row["reminder_id"]: row for row in connection.execute("SELECT * FROM reminder_outbox")}
        expected_ids = {created, updated}
        if existing:
            expected_ids.add(existing["reminder_id"])
            assert rows[existing["reminder_id"]] == existing
        assert set(rows) == expected_ids

        for reminder_id, version, kind in [(created, 1, "reminder.created"), (updated, 3, "reminder.updated")]:
            row = rows[reminder_id]
            payload = row["payload"]
            assert row["published_at"] is None
            assert row["version"] == payload["version"] == version
            assert payload["eventId"] == str(row["event_id"])
            assert payload["reminderId"] == str(reminder_id)
            assert payload["groupId"] == str(room)
            assert payload["type"] == kind
            assert payload["recipientUserIds"] == [str(owner)]
            assert datetime.fromisoformat(payload["sendAt"]) == future - timedelta(minutes=15)

        connection.execute("SELECT enqueue_reminder_snapshot(r) FROM reminders r WHERE id=%s", (created,))
        assert connection.execute("SELECT * FROM reminder_outbox WHERE reminder_id=%s",
                                  (created,)).fetchone() == rows[created]

        connection.execute("UPDATE reminders SET version=version+1, status='cancelled' WHERE id=%s", (updated,))
        cancelled = connection.execute(
            "SELECT payload FROM reminder_outbox WHERE reminder_id=%s AND version=4", (updated,),
        ).fetchone()["payload"]
        assert cancelled["type"] == "reminder.cancelled" and cancelled["sendAt"] is None
