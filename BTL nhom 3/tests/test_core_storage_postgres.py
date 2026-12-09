"""Issue #46 integration checks. CORE_TEST_DSN must point at a test PostgreSQL.

Each test owns a random schema; no existing schema or row is modified.
"""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import os
from pathlib import Path
import sys
from threading import Barrier
from uuid import uuid4

import psycopg
from psycopg import sql
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
import pytest

CORE = Path(__file__).resolve().parents[1] / "services" / "core"
sys.path.insert(0, str(CORE))
from app import migrate as migrator  # noqa: E402

# Later issues add migrations (003 in #47); C01 checks must cover every version present.
ALL_MIGRATIONS = sorted(path.stem for path in (CORE / "migrations").glob("*.sql"))


@pytest.fixture
def storage(monkeypatch):
    dsn = os.environ.get("CORE_TEST_DSN")
    if not dsn:
        pytest.skip("Set CORE_TEST_DSN to run real PostgreSQL integration tests")
    schema = "issue46_" + uuid4().hex
    with psycopg.connect(dsn, connect_timeout=5) as connection:
        connection.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(schema)))

    def connect():
        return psycopg.connect(dsn, options=f"-c search_path={schema}", row_factory=dict_row, connect_timeout=5)

    monkeypatch.setattr(migrator, "connect", connect)
    try:
        yield connect
    finally:
        with psycopg.connect(dsn, connect_timeout=5) as connection:
            connection.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(schema)))


def chat(connection):
    user = connection.execute("""INSERT INTO users(email, display_name, password_hash)
        VALUES (%s, 'Chủ phòng', 'preserved-hash') RETURNING id""", (f"{uuid4()}@example.com",)).fetchone()["id"]
    group = connection.execute("""INSERT INTO groups(name, invite_code, last_message_seq)
        VALUES ('Phòng cũ', %s, 1) RETURNING id""", (str(uuid4()),)).fetchone()["id"]
    connection.execute("INSERT INTO memberships(group_id,user_id,role) VALUES (%s,%s,'owner')", (group, user))
    connection.execute("""INSERT INTO sessions(user_id,refresh_token_hash,expires_at)
        VALUES (%s,%s,now() + interval '1 day')""", (user, str(uuid4())))
    message = connection.execute("""INSERT INTO messages(group_id,sender_id,text,seq)
        VALUES (%s,%s,'@AI họp lúc 10h ngày 10/12',1) RETURNING id""", (group, user)).fetchone()["id"]
    return user, group, message


def create_run(connection, user, group, message, key="same-key", focus=None):
    # Compare normalized request objects with JSONB equality, independent of key order.
    payload = {"triggerMessageId": str(message), "focusMessageId": str(focus) if focus else None}
    return connection.execute("""INSERT INTO analysis_runs
        (requested_by,group_id,trigger_message_id,focus_message_id,idempotency_key,request_payload)
        VALUES (%s,%s,%s,%s,%s,%s) RETURNING id""",
        (user, group, message, focus, key, Jsonb(payload))).fetchone()["id"]


def create_reminder(connection, group, run, **overrides):
    values = dict(title="Họp nhóm", starts_at=datetime(2026, 12, 10, 3, tzinfo=timezone.utc),
                  timezone="Asia/Ho_Chi_Minh", lead_minutes=15, status="active", version=1)
    values.update(overrides)
    return connection.execute("""INSERT INTO reminders
        (group_id,analysis_run_id,title,starts_at,timezone,lead_minutes,status,version)
        VALUES (%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *""", (group, run, *values.values())).fetchone()


def snapshot(connection):
    return {table: connection.execute(sql.SQL("SELECT * FROM {} ORDER BY id").format(sql.Identifier(table))).fetchall()
            for table in ("users", "sessions", "groups", "memberships", "messages")}


def test_upgrade_preserves_all_week13_rows_and_migrator_is_repeatable(storage):
    with storage() as connection:
        connection.execute((CORE / "migrations/001_core.sql").read_text(encoding="utf-8"))
        connection.execute("CREATE TABLE schema_migrations(version text PRIMARY KEY)")
        connection.execute("INSERT INTO schema_migrations VALUES ('001_core')")
        chat(connection)
        before = snapshot(connection)
    migrator.migrate()
    migrator.migrate()
    with storage() as connection:
        assert snapshot(connection) == before
        assert [row["version"] for row in connection.execute(
            "SELECT version FROM schema_migrations ORDER BY version")] == ALL_MIGRATIONS
        user, group, message = before["users"][0]["id"], before["groups"][0]["id"], before["messages"][0]["id"]
        create_run(connection, user, group, message)
        connection.execute("""INSERT INTO messages(group_id,sender_id,text,seq,reply_to_id)
            VALUES (%s,%s,'Chat sau nâng cấp',2,%s)""", (group, user, message))


def test_fresh_migration_and_concurrent_migrators(storage):
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(lambda _: migrator.migrate(), range(2)))
    with storage() as connection:
        assert connection.execute("SELECT count(*) AS n FROM schema_migrations").fetchone()["n"] == len(ALL_MIGRATIONS)
        chat(connection)


def test_idempotency_scope_payload_and_same_room_references(storage):
    migrator.migrate()
    with storage() as connection:
        user, group, message = chat(connection)
        other_user, other_group, other_message = chat(connection)
        run = create_run(connection, user, group, message)
        with pytest.raises(psycopg.errors.UniqueViolation), connection.transaction():
            create_run(connection, user, group, message)
        create_run(connection, other_user, group, message)
        create_run(connection, user, other_group, other_message)
        for trigger, focus in ((other_message, None), (message, other_message)):
            with pytest.raises(psycopg.errors.ForeignKeyViolation), connection.transaction():
                create_run(connection, user, group, trigger, key=str(uuid4()), focus=focus)
        assert connection.execute("SELECT request_payload = %s AS equal FROM analysis_runs WHERE id=%s",
            (Jsonb({"focusMessageId": None, "triggerMessageId": str(message)}), run)).fetchone()["equal"]
        assert not connection.execute("SELECT request_payload = %s AS equal FROM analysis_runs WHERE id=%s",
            (Jsonb({"focusMessageId": str(message), "triggerMessageId": str(message)}), run)).fetchone()["equal"]
        with pytest.raises(psycopg.errors.ForeignKeyViolation), connection.transaction():
            create_reminder(connection, other_group, run)


def test_two_transactions_can_only_create_one_reminder_and_reconnect_reads_it(storage):
    migrator.migrate()
    with storage() as connection:
        user, group, message = chat(connection)
        run = create_run(connection, user, group, message)
    barrier = Barrier(2)

    def contender(_):
        try:
            with storage() as connection:
                connection.execute("SET LOCAL statement_timeout = '10s'")
                barrier.wait(timeout=10)
                reminder = create_reminder(connection, group, run)
                connection.execute("""UPDATE analysis_runs SET status='completed', outcome='scheduled',
                    evidence_message_ids=%s, updated_at=now() WHERE id=%s""", ([message], run))
            return reminder["id"]
        except psycopg.errors.UniqueViolation:
            return None

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(contender, range(2)))
    assert sum(result is not None for result in results) == 1
    with storage() as connection:
        persisted = connection.execute("""SELECT r.*, a.status AS run_status, a.outcome FROM reminders r
            JOIN analysis_runs a ON a.id=r.analysis_run_id WHERE a.id=%s""", (run,)).fetchall()
        assert len(persisted) == 1
        assert persisted[0]["id"] == next(result for result in results if result)
        assert persisted[0]["run_status"] == "completed"
        assert persisted[0]["outcome"] == "scheduled"
        assert persisted[0]["starts_at"] == datetime(2026, 12, 10, 3, tzinfo=timezone.utc)
        assert persisted[0]["timezone"] == "Asia/Ho_Chi_Minh"
        assert persisted[0]["lead_minutes"] == 15 and persisted[0]["version"] == 1


def test_schedule_and_result_roll_back_together(storage):
    migrator.migrate()
    with storage() as connection:
        user, group, message = chat(connection)
        run = create_run(connection, user, group, message)
    with pytest.raises(psycopg.errors.CheckViolation), storage() as connection:
        create_reminder(connection, group, run)
        # Invalid result must roll back the schedule insert in the same transaction.
        connection.execute("UPDATE analysis_runs SET status='completed',outcome='scheduled' WHERE id=%s", (run,))
    with storage() as connection:
        assert connection.execute("SELECT status FROM analysis_runs WHERE id=%s", (run,)).fetchone()["status"] == "queued"
        assert connection.execute("SELECT count(*) AS n FROM reminders").fetchone()["n"] == 0


@pytest.mark.parametrize("values", [
    {"lead_minutes": -1}, {"lead_minutes": None}, {"version": 0},
    {"status": "unknown"}, {"title": " "}, {"timezone": " "},
])
def test_invalid_reminder_values_are_rejected(storage, values):
    migrator.migrate()
    with storage() as connection:
        user, group, message = chat(connection)
        run = create_run(connection, user, group, message)
        with pytest.raises(psycopg.IntegrityError), connection.transaction():
            create_reminder(connection, group, run, **values)


@pytest.mark.parametrize("outcome,question,evidence,error", [
    ("needs_clarification", "Họp ngày nào?", True, None),
    ("no_action", None, False, None),
    (None, None, False, "AI_INVALID_RESPONSE"),
])
def test_non_scheduled_results_and_errors_survive_reconnect(storage, outcome, question, evidence, error):
    migrator.migrate()
    with storage() as connection:
        user, group, message = chat(connection)
        run = create_run(connection, user, group, message)
        connection.execute("""UPDATE analysis_runs SET status=%s, outcome=%s, question=%s,
            evidence_message_ids=%s,error_code=%s WHERE id=%s""",
            ("failed" if error else "completed", outcome, question, [message] if evidence else [], error, run))
    with storage() as connection:
        row = connection.execute("SELECT * FROM analysis_runs WHERE id=%s", (run,)).fetchone()
        assert (row["outcome"], row["question"], row["error_code"]) == (outcome, question, error)
        assert connection.execute("SELECT count(*) AS n FROM reminders").fetchone()["n"] == 0
