"""Issue #47 (T14-C02): POST /groups/{groupId}/analysis-runs on a real PostgreSQL.

CORE_TEST_DSN must point at a disposable test PostgreSQL. Each test creates its own
random schema, runs every Core migration into it and drops only that schema afterwards.
Every HTTP request opens its own DB connection (the real ``database`` dependency), so the
concurrency tests exercise separate PostgreSQL sessions, not a shared fake.
"""

from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import sys
import threading
import time
from uuid import UUID, uuid4

import psycopg
from psycopg import sql
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
import pytest

CORE = Path(__file__).resolve().parents[1] / "services" / "core"
sys.path.insert(0, str(CORE))
os.environ.setdefault("JWT_SECRET", "issue47-local-test-secret-0123456789abcdef")

from fastapi.testclient import TestClient  # noqa: E402

from app import analysis_queue, analysis_runs, database as database_module, migrate as migrator  # noqa: E402
from app.main import app  # noqa: E402

PASSWORD = "issue47-pass"


@pytest.fixture
def pg(monkeypatch):
    dsn = os.environ.get("CORE_TEST_DSN")
    if not dsn:
        pytest.skip("Set CORE_TEST_DSN to run real PostgreSQL integration tests")
    schema = "issue47_" + uuid4().hex
    with psycopg.connect(dsn, connect_timeout=5) as connection:
        connection.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(schema)))

    def connect():
        return psycopg.connect(dsn, options=f"-c search_path={schema}", row_factory=dict_row, connect_timeout=5)

    monkeypatch.setattr(database_module, "connect", connect)
    monkeypatch.setattr(migrator, "connect", connect)
    monkeypatch.setattr(analysis_queue, "_dispatcher", None)
    app.dependency_overrides.clear()
    try:
        migrator.migrate()
        yield connect
    finally:
        with psycopg.connect(dsn, connect_timeout=5) as connection:
            connection.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(schema)))


class World:
    """Owner + member share room A; outsider owns room B. Built via the public API."""

    def __init__(self, client, connect):
        self.client, self.connect = client, connect
        self.owner, self.owner_id = self.login("owner")
        self.member, self.member_id = self.login("member")
        self.outsider, self.outsider_id = self.login("outsider")
        self.group = self.create_group(self.owner, "Phòng A")
        invite = client.get(f"/api/v1/groups/{self.group}", headers=self.auth(self.owner)).json()["inviteCode"]
        assert client.post("/api/v1/memberships", json={"inviteCode": invite}, headers=self.auth(self.member)).status_code == 201
        self.context = self.message(self.owner, self.group, "Mai họp nhóm lúc 10h nhé")
        self.trigger = self.message(self.owner, self.group, "@AI nhắc cả nhóm họp lúc 10h ngày 10/12")
        self.group_b = self.create_group(self.outsider, "Phòng B")
        self.message_b = self.message(self.outsider, self.group_b, "Tin ở phòng khác")

    @staticmethod
    def auth(token):
        return {"Authorization": f"Bearer {token}"}

    def login(self, name):
        email = f"{name}-{uuid4().hex[:8]}@example.com"
        user = self.client.post("/api/v1/users", json={"displayName": name, "email": email, "password": PASSWORD})
        assert user.status_code == 201, user.text
        session = self.client.post("/api/v1/sessions", json={"email": email, "password": PASSWORD})
        return session.json()["accessToken"], user.json()["id"]

    def create_group(self, token, name):
        response = self.client.post("/api/v1/groups", json={"name": name}, headers=self.auth(token))
        assert response.status_code == 201
        return response.json()["id"]

    def message(self, token, group, text):
        response = self.client.post(f"/api/v1/groups/{group}/messages", json={"text": text}, headers=self.auth(token))
        assert response.status_code == 201
        return response.json()["id"]

    def post(self, token=None, group=None, key="key-1", body=None, *, raw=None, headers=None):
        all_headers = {} if token is None else self.auth(token)
        if key is not None:
            all_headers["Idempotency-Key"] = key
        all_headers.update(headers or {})
        if body is None and raw is None:
            body = {"triggerMessageId": self.trigger}
        content = raw if raw is not None else json.dumps(body)
        return self.client.post(f"/api/v1/groups/{group or self.group}/analysis-runs", content=content,
                                headers={"Content-Type": "application/json", **all_headers})

    def runs(self, where="TRUE", params=()):
        with self.connect() as connection:
            return connection.execute(f"SELECT * FROM analysis_runs WHERE {where} ORDER BY created_at", params).fetchall()


@pytest.fixture
def world(pg):
    return World(TestClient(app), pg)


def assert_error(response, status, code):
    assert response.status_code == status, response.text
    body = response.json()
    assert set(body) == {"code", "message", "requestId"} and body["code"] == code
    UUID(body["requestId"])


def assert_accepted(response, world, group=None):
    assert response.status_code == 202, response.text
    body = response.json()
    assert set(body) == {"id", "status"}
    UUID(body["id"])
    assert response.headers["location"] == f"/api/v1/groups/{group or world.group}/analysis-runs/{body['id']}"
    return body


# --- request handling --------------------------------------------------------------------

def test_valid_request_is_committed_queued_with_location(world):
    body = assert_accepted(world.post(world.owner, body={"triggerMessageId": world.trigger,
                                                         "focusMessageId": world.context}), world)
    assert body["status"] == "queued"
    [row] = world.runs()  # read from a different connection: proves the run was committed
    assert str(row["id"]) == body["id"] and row["status"] == "queued"
    assert str(row["requested_by"]) == world.owner_id and str(row["group_id"]) == world.group
    assert row["idempotency_key"] == "key-1" and row["attempt_count"] == 0 and row["claim_token"] is None
    assert row["request_payload"] == {"triggerMessageId": world.trigger, "focusMessageId": world.context}


def test_payload_is_normalized_and_compared_semantically(world):
    first = assert_accepted(world.post(world.owner, body={"triggerMessageId": world.trigger.upper()}), world)
    [row] = world.runs()
    assert row["request_payload"] == {"triggerMessageId": world.trigger, "focusMessageId": None}
    hyphenless = world.trigger.replace("-", "")
    again = assert_accepted(world.post(world.owner, body={"triggerMessageId": hyphenless}), world)
    assert again["id"] == first["id"]
    # key order / explicit focus are semantic, not textual
    second = assert_accepted(world.post(world.owner, key="key-2", raw=json.dumps(
        {"focusMessageId": world.context.upper(), "triggerMessageId": world.trigger})), world)
    replay = assert_accepted(world.post(world.owner, key="key-2", body={
        "triggerMessageId": world.trigger, "focusMessageId": world.context}), world)
    assert replay["id"] == second["id"] and len(world.runs()) == 2


def test_same_key_same_payload_replays_and_changed_payload_conflicts(world):
    first = assert_accepted(world.post(world.owner), world)
    for _ in range(3):
        assert assert_accepted(world.post(world.owner), world)["id"] == first["id"]
    assert_error(world.post(world.owner, body={"triggerMessageId": world.context}), 409, "CONFLICT")
    assert_error(world.post(world.owner, body={"triggerMessageId": world.trigger, "focusMessageId": world.context}),
                 409, "CONFLICT")
    assert len(world.runs()) == 1


@pytest.mark.parametrize("case", [
    "missing_key", "empty_key", "key_129", "two_keys", "not_json", "array", "missing_trigger", "bad_uuid",
    "number_uuid", "extra_field", "null_focus", "trigger_other_room", "focus_other_room", "unknown_message",
])
def test_validation_errors_are_422_and_create_nothing(world, case):
    w = world
    kwargs = {
        "missing_key": dict(key=None),
        "empty_key": dict(key=""),
        "key_129": dict(key="k" * 129),
        "two_keys": dict(headers=None),
        "not_json": dict(raw="{not json"),
        "array": dict(raw=json.dumps([w.trigger])),
        "missing_trigger": dict(body={"focusMessageId": w.context}),
        "bad_uuid": dict(body={"triggerMessageId": "not-a-uuid"}),
        "number_uuid": dict(body={"triggerMessageId": 42}),
        "extra_field": dict(body={"triggerMessageId": w.trigger, "groupId": w.group}),
        "null_focus": dict(body={"triggerMessageId": w.trigger, "focusMessageId": None}),
        "trigger_other_room": dict(body={"triggerMessageId": w.message_b}),
        "focus_other_room": dict(body={"triggerMessageId": w.trigger, "focusMessageId": w.message_b}),
        "unknown_message": dict(body={"triggerMessageId": str(uuid4())}),
    }[case]
    if case == "two_keys":
        response = w.client.post(f"/api/v1/groups/{w.group}/analysis-runs", content=json.dumps(
            {"triggerMessageId": w.trigger}), headers=[("Authorization", f"Bearer {w.owner}"),
            ("Content-Type", "application/json"), ("Idempotency-Key", "a"), ("Idempotency-Key", "b")])
    else:
        response = w.post(w.owner, **kwargs)
    assert_error(response, 422, "VALIDATION_ERROR")
    assert w.runs() == []


@pytest.mark.parametrize("field", ["triggerMessageId", "focusMessageId"])
def test_ai_message_rejected_as_trigger_or_focus(world, field):
    with world.connect() as connection:
        seq = connection.execute(
            """UPDATE groups SET last_message_seq = last_message_seq + 1
               WHERE id = %s RETURNING last_message_seq""",
            (world.group,),
        ).fetchone()["last_message_seq"]
        ai_message_id = connection.execute(
            """INSERT INTO messages (group_id, sender_type, text, seq)
               VALUES (%s, 'ai', 'Câu hỏi làm rõ', %s) RETURNING id""",
            (world.group, seq),
        ).fetchone()["id"]
    payload = {"triggerMessageId": world.trigger, field: str(ai_message_id)}
    assert_error(world.post(world.owner, body=payload), 422, "VALIDATION_ERROR")
    assert world.runs() == []


def test_idempotency_key_length_boundaries(world):
    assert_accepted(world.post(world.owner, key="k"), world)
    assert_accepted(world.post(world.owner, key="k" * 128), world)
    assert len(world.runs()) == 2


def test_authentication_membership_and_group_errors(world):
    w = world
    assert_error(w.post(None), 401, "UNAUTHENTICATED")
    assert_error(w.post("not-a-jwt"), 401, "UNAUTHENTICATED")
    assert_error(w.post(w.outsider), 403, "FORBIDDEN")
    # membership is checked before body/key validation: outsiders learn nothing more
    assert_error(w.post(w.outsider, key=None, raw="{bad"), 403, "FORBIDDEN")
    assert_error(w.post(w.owner, group=str(uuid4())), 404, "NOT_FOUND")
    assert_error(w.post(w.owner, group="not-a-uuid"), 404, "NOT_FOUND")
    assert w.runs() == []


def test_key_scope_is_per_account_and_per_room(world):
    w = world
    owner_a = assert_accepted(w.post(w.owner, key="shared"), w)
    member_a = assert_accepted(w.post(w.member, key="shared"), w)
    owner_b = assert_accepted(w.post(w.outsider, group=w.group_b, key="shared",
                                     body={"triggerMessageId": w.message_b}), w, group=w.group_b)
    assert len({owner_a["id"], member_a["id"], owner_b["id"]}) == 3
    assert len(w.runs("idempotency_key = 'shared'")) == 3


# --- concurrency on separate PostgreSQL connections --------------------------------------

def concurrent_posts(world, bodies, token=None, key="race-key"):
    barrier = threading.Barrier(len(bodies))

    def send(body):
        barrier.wait(timeout=10)
        return world.post(token or world.owner, key=key, body=body)

    with ThreadPoolExecutor(max_workers=len(bodies)) as pool:
        return list(pool.map(send, bodies))


def test_concurrent_same_key_same_payload_returns_one_run(world):
    responses = concurrent_posts(world, [{"triggerMessageId": world.trigger}] * 8)
    ids = {assert_accepted(response, world)["id"] for response in responses}
    assert len(ids) == 1
    assert len(world.runs("idempotency_key = 'race-key'")) == 1


def test_concurrent_same_key_different_payload_one_accepted_one_conflict(world):
    responses = concurrent_posts(world, [{"triggerMessageId": world.trigger},
                                         {"triggerMessageId": world.context}])
    assert sorted(r.status_code for r in responses) == [202, 409]
    assert_error(next(r for r in responses if r.status_code == 409), 409, "CONFLICT")
    [row] = world.runs()
    assert str(row["id"]) == next(r for r in responses if r.status_code == 202).json()["id"]


def test_concurrent_different_accounts_and_rooms_are_independent(world):
    w = world
    barrier = threading.Barrier(3)
    calls = [(w.owner, w.group, {"triggerMessageId": w.trigger}),
             (w.member, w.group, {"triggerMessageId": w.trigger}),
             (w.outsider, w.group_b, {"triggerMessageId": w.message_b})]

    def send(call):
        barrier.wait(timeout=10)
        return w.post(call[0], group=call[1], key="race-key", body=call[2])

    with ThreadPoolExecutor(max_workers=3) as pool:
        responses = list(pool.map(send, calls))
    assert [r.status_code for r in responses] == [202, 202, 202]
    assert len({r.json()["id"] for r in responses}) == 3 and len(w.runs()) == 3


def _raw_insert(connection, world, payload_trigger):
    body = analysis_runs.AnalysisRunInput(triggerMessageId=payload_trigger)
    return analysis_runs.insert_or_get_run(connection, world.owner_id, world.group, "held-key", body,
                                           analysis_runs.normalized_payload(body))


@pytest.mark.parametrize("second_trigger,outcome", [("same", "replay"), ("other", "conflict"), ("same", "rollback")])
def test_unique_constraint_waits_for_uncommitted_competitor(world, second_trigger, outcome):
    """Deterministic interleaving: connection A holds an uncommitted INSERT for the key."""
    w = world
    first = w.connect()
    run_a, created_a = _raw_insert(first, w, w.trigger)
    assert created_a
    result = {}

    def contender():
        with w.connect() as second:
            try:
                result["value"] = _raw_insert(second, w, w.trigger if second_trigger == "same" else w.context)
                second.commit()
            except Exception as error:  # noqa: BLE001 - the assertion below inspects it
                result["error"] = error

    thread = threading.Thread(target=contender)
    thread.start()
    time.sleep(0.5)
    assert thread.is_alive(), "second INSERT must block on the unique index while A is uncommitted"
    if outcome == "rollback":
        first.rollback()
    else:
        first.commit()
    first.close()
    thread.join(10)
    if outcome == "replay":
        assert result["value"][0]["id"] == run_a["id"] and result["value"][1] is False
    elif outcome == "conflict":
        assert getattr(result["error"], "status", None) == 409
    else:
        assert result["value"][1] is True and result["value"][0]["id"] != run_a["id"]
    assert len(w.runs("idempotency_key = 'held-key'")) == 1


# --- claim / processing hand-off ---------------------------------------------------------

def scheduled_apply(evidence):
    def apply(connection, row):
        connection.execute(
            """INSERT INTO reminders (group_id, analysis_run_id, title, starts_at, timezone, lead_minutes)
               VALUES (%s, %s, 'Họp nhóm', '2026-12-10T10:00:00+07:00', 'Asia/Ho_Chi_Minh', 15)""",
            (row["group_id"], row["id"]))
        connection.execute(
            """UPDATE analysis_runs SET status = 'completed', outcome = 'scheduled',
                   evidence_message_ids = %s, updated_at = now() WHERE id = %s""", ([evidence], row["id"]))
    return apply


def reminder_count(world, run_id):
    with world.connect() as connection:
        return connection.execute("SELECT count(*) AS n FROM reminders WHERE analysis_run_id = %s",
                                  (run_id,)).fetchone()["n"]


def test_retry_while_queued_processing_and_finished_never_requeues(world):
    w = world
    run = assert_accepted(w.post(w.owner), w)
    assert run["status"] == "queued"
    assert assert_accepted(w.post(w.owner), w) == run  # queued replay

    with w.connect() as connection:
        claimed = analysis_queue.claim_next_run(connection)
    assert str(claimed["id"]) == run["id"] and claimed["attempt_count"] == 1
    replay = assert_accepted(w.post(w.owner), w)
    assert replay == {"id": run["id"], "status": "processing"}
    with w.connect() as connection:
        assert analysis_queue.claim_next_run(connection) is None  # replay did not enqueue again
        assert analysis_queue.finish_claimed_run(connection, claimed["id"], claimed["claim_token"],
                                                 scheduled_apply(UUID(w.trigger))) == "applied"
    assert assert_accepted(w.post(w.owner), w) == {"id": run["id"], "status": "completed"}
    with w.connect() as connection:
        assert analysis_queue.claim_next_run(connection) is None
        # a duplicate finish (e.g. retried worker) writes nothing new
        assert analysis_queue.finish_claimed_run(connection, claimed["id"], claimed["claim_token"],
                                                 scheduled_apply(UUID(w.trigger))) == "already_terminal"
    assert reminder_count(w, run["id"]) == 1
    [row] = w.runs()
    assert row["attempt_count"] == 1 and row["status"] == "completed"


def test_failed_run_is_replayed_not_reprocessed(world):
    w = world
    run = assert_accepted(w.post(w.owner), w)
    analysis_queue.process_one(lambda claimed: analysis_queue.mark_failed("AI_UNAVAILABLE"), w.connect)
    assert assert_accepted(w.post(w.owner), w) == {"id": run["id"], "status": "failed"}
    assert analysis_queue.process_one(lambda claimed: pytest.fail("must not run"), w.connect) is None
    assert w.runs()[0]["error_code"] == "AI_UNAVAILABLE"


def test_concurrent_workers_claim_a_run_once(world):
    w = world
    run = assert_accepted(w.post(w.owner), w)
    barrier = threading.Barrier(6)

    def claim(_):
        with w.connect() as connection:
            barrier.wait(timeout=10)
            return analysis_queue.claim_next_run(connection)

    with ThreadPoolExecutor(max_workers=6) as pool:
        claims = [c for c in pool.map(claim, range(6)) if c is not None]
    assert len(claims) == 1 and str(claims[0]["id"]) == run["id"]


def test_concurrent_posts_then_concurrent_workers_produce_one_business_result(world):
    w = world
    responses = concurrent_posts(w, [{"triggerMessageId": w.trigger}] * 4)
    run_id = {r.json()["id"] for r in responses}.pop()
    calls = []

    def processor(claimed):
        calls.append(claimed["id"])
        time.sleep(0.2)
        return scheduled_apply(UUID(w.trigger))

    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda _: analysis_queue.process_one(processor, w.connect), range(4)))
    assert results.count("applied") == 1 and len(calls) == 1
    assert reminder_count(w, run_id) == 1 and len(w.runs()) == 1


def test_processor_runs_without_db_lock_on_the_run(world):
    w = world
    assert_accepted(w.post(w.owner), w)
    observed = {}

    def processor(claimed):
        with w.connect() as other:  # would raise LockNotAvailable if the claim held a row lock
            other.execute("SELECT id FROM analysis_runs WHERE id = %s FOR UPDATE NOWAIT", (claimed["id"],))
            observed["status"] = other.execute("SELECT status FROM analysis_runs WHERE id = %s",
                                               (claimed["id"],)).fetchone()["status"]
        return analysis_queue.mark_failed("AI_UNAVAILABLE")

    assert analysis_queue.process_one(processor, w.connect) == "applied"
    assert observed["status"] == "processing"  # claim committed before the slow work


def test_expired_lease_is_reclaimed_and_stale_worker_is_fenced(world):
    w = world
    run = assert_accepted(w.post(w.owner), w)
    with w.connect() as connection:
        stale = analysis_queue.claim_next_run(connection, lease_seconds=0)  # simulated crash/hang
        fresh = analysis_queue.claim_next_run(connection)
        assert fresh["id"] == stale["id"] and fresh["claim_token"] != stale["claim_token"]
        assert fresh["attempt_count"] == 2
        assert analysis_queue.finish_claimed_run(connection, stale["id"], stale["claim_token"],
                                                 scheduled_apply(UUID(w.trigger))) == "lost_claim"
        assert analysis_queue.finish_claimed_run(connection, fresh["id"], fresh["claim_token"],
                                                 scheduled_apply(UUID(w.trigger))) == "applied"
        assert analysis_queue.finish_claimed_run(connection, stale["id"], stale["claim_token"],
                                                 scheduled_apply(UUID(w.trigger))) == "already_terminal"
    assert reminder_count(w, run["id"]) == 1


def test_exhausted_attempts_end_failed(world):
    w = world
    assert_accepted(w.post(w.owner), w)
    with w.connect() as connection:
        assert analysis_queue.claim_next_run(connection, lease_seconds=0, max_attempts=1)
        assert analysis_queue.claim_next_run(connection, max_attempts=1) is None
        assert len(analysis_queue.expire_exhausted_runs(connection, max_attempts=1)) == 1
    [row] = w.runs()
    assert (row["status"], row["error_code"]) == ("failed", analysis_queue.EXHAUSTED_ERROR_CODE)


def test_failure_inside_result_transaction_rolls_back_side_effects(world):
    w = world
    run = assert_accepted(w.post(w.owner), w)

    def broken(claimed):
        def apply(connection, row):
            scheduled_apply(UUID(w.trigger))(connection, row)
            raise RuntimeError("simulated failure after INSERT reminder")
        return apply

    assert analysis_queue.process_one(broken, w.connect) == "applied"  # failure recorded separately
    [row] = w.runs()
    assert (row["status"], row["error_code"]) == ("failed", analysis_queue.PROCESSING_ERROR_CODE)
    assert reminder_count(w, run["id"]) == 0


def test_processor_exception_marks_failed(world):
    w = world
    assert_accepted(w.post(w.owner), w)

    def boom(claimed):
        raise TimeoutError("AI timeout")

    assert analysis_queue.process_one(boom, w.connect) == "applied"
    assert w.runs()[0]["status"] == "failed"


def test_dispatcher_picks_up_committed_runs_via_wake_and_polling(world, monkeypatch):
    w = world
    queued_before_start = assert_accepted(w.post(w.owner, key="before-start"), w)  # gap: no worker yet
    dispatcher = analysis_queue.Dispatcher(lambda claimed: scheduled_apply(claimed["trigger_message_id"]),
                                           connect=w.connect, poll_seconds=0.2)
    monkeypatch.setattr(analysis_queue, "_dispatcher", dispatcher)
    dispatcher.start()
    try:
        after_start = assert_accepted(w.post(w.owner, key="after-start"), w)
        deadline = time.time() + 10
        while time.time() < deadline and any(r["status"] != "completed" for r in w.runs()):
            time.sleep(0.1)
    finally:
        dispatcher.stop()
    assert [r["status"] for r in w.runs()] == ["completed", "completed"]
    assert reminder_count(w, queued_before_start["id"]) == 1 and reminder_count(w, after_start["id"]) == 1


def test_migration_003_recovers_legacy_processing_rows(pg):
    connect = pg
    # Rebuild a C01-only database in this schema, add a stuck 'processing' row, then upgrade.
    with connect() as connection:
        connection.execute("""DO $$ DECLARE t text; BEGIN
            FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = current_schema() LOOP
              EXECUTE format('DROP TABLE %I CASCADE', t); END LOOP; END $$""")
        for name in ("001_core", "002_analysis_reminders"):
            connection.execute((CORE / f"migrations/{name}.sql").read_text(encoding="utf-8"))
        connection.execute("CREATE TABLE schema_migrations(version text PRIMARY KEY)")
        connection.execute("INSERT INTO schema_migrations VALUES ('001_core'), ('002_analysis_reminders')")
        user = connection.execute("""INSERT INTO users(email, display_name, password_hash)
            VALUES ('legacy@example.com', 'Legacy', 'x') RETURNING id""").fetchone()["id"]
        group = connection.execute("""INSERT INTO groups(name, invite_code, last_message_seq)
            VALUES ('Legacy', 'legacy-invite', 1) RETURNING id""").fetchone()["id"]
        message = connection.execute("""INSERT INTO messages(group_id, sender_id, text, seq)
            VALUES (%s, %s, '@AI họp', 1) RETURNING id""", (group, user)).fetchone()["id"]
        connection.execute("""INSERT INTO analysis_runs(requested_by, group_id, trigger_message_id,
            idempotency_key, request_payload, status) VALUES (%s, %s, %s, 'legacy', %s, 'processing')""",
            (user, group, message, Jsonb({"triggerMessageId": str(message), "focusMessageId": None})))
    migrator.migrate()
    with connect() as connection:
        row = connection.execute("SELECT * FROM analysis_runs").fetchone()
        assert row["claim_token"] is not None and row["attempt_count"] == 1
        reclaimed = analysis_queue.claim_next_run(connection)
        assert reclaimed["id"] == row["id"] and reclaimed["attempt_count"] == 2
        with pytest.raises(psycopg.errors.CheckViolation), connection.transaction():
            connection.execute("UPDATE analysis_runs SET claim_token = NULL WHERE id = %s", (row["id"],))
