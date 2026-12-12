"""Unit and contract tests for SmartSchedule Core API using FastAPI TestClient."""

from concurrent.futures import ThreadPoolExecutor
import datetime as dt
from datetime import datetime, timedelta, timezone
import os
from pathlib import Path
import sys
import threading
from uuid import UUID, uuid4

if not hasattr(dt, "UTC"):
    dt.UTC = timezone.utc
UTC = dt.UTC

from fastapi.testclient import TestClient
import pytest

CORE_DIR = Path(__file__).resolve().parents[1] / "services" / "core"
if str(CORE_DIR) not in sys.path:
    sys.path.insert(0, str(CORE_DIR))

os.environ.setdefault("JWT_SECRET", "0123456789abcdef0123456789abcdef")

from app import auth as auth_module  # noqa: E402
from app.auth import passwords  # noqa: E402
from app.database import database  # noqa: E402
from app.main import app  # noqa: E402


class FakeResult:
    def __init__(self, rows):
        self._rows = rows

    def fetchone(self):
        return self._rows[0] if self._rows else None

    def fetchall(self):
        return list(self._rows)


class FakeDatabase:
    def __init__(self):
        self.lock = threading.Lock()
        self.users = {}
        self.sessions = {}
        self.groups = {}
        self.memberships = {}
        self.messages = {}
        self.analysis_runs = {}
        self.reminders = {}
        self.user_calendar_events = {}

    def commit(self):
        pass

    def rollback(self):
        pass

    def execute(self, query, params=()):
        sql = " ".join(query.split())
        with self.lock:
            if sql.startswith("INSERT INTO users (email, display_name, password_hash)"):
                email, display_name, password_hash = params
                if any(u["email"] == email for u in self.users.values()):
                    return FakeResult([])
                uid = uuid4()
                row = {
                    "id": uid,
                    "email": email,
                    "display_name": display_name,
                    "password_hash": password_hash,
                    "system_role": "user",
                    "status": "active",
                    "created_at": datetime.now(UTC),
                    "deleted_at": None,
                }
                self.users[uid] = row
                return FakeResult([{
                    "id": row["id"],
                    "display_name": row["display_name"],
                    "email": row["email"],
                    "system_role": row["system_role"],
                    "status": row["status"],
                }])

            if sql == "SELECT * FROM users WHERE email = %s AND deleted_at IS NULL":
                email = params[0]
                rows = [u for u in self.users.values() if u["email"] == email and u["deleted_at"] is None]
                return FakeResult(rows)

            if sql.startswith("INSERT INTO sessions (user_id, refresh_token_hash, expires_at)"):
                user_id, token_hash, expires_at = params
                sid = uuid4()
                row = {
                    "id": sid,
                    "user_id": user_id,
                    "refresh_token_hash": token_hash,
                    "expires_at": expires_at,
                    "revoked_at": None,
                }
                self.sessions[sid] = row
                return FakeResult([{"id": sid}])

            if sql.startswith("UPDATE sessions s SET refresh_token_hash = %s, expires_at = %s FROM users u"):
                new_hash, new_exp, old_hash = params
                now = datetime.now(UTC)
                for session in self.sessions.values():
                    if session["refresh_token_hash"] != old_hash:
                        continue
                    user = self.users.get(session["user_id"])
                    if (
                        session["revoked_at"] is not None
                        or session["expires_at"] <= now
                        or user is None
                        or user["deleted_at"] is not None
                        or user["status"] != "active"
                    ):
                        return FakeResult([])
                    session["refresh_token_hash"] = new_hash
                    session["expires_at"] = new_exp
                    return FakeResult([{
                        "session_id": session["id"],
                        "id": user["id"],
                        "display_name": user["display_name"],
                        "email": user["email"],
                        "system_role": user["system_role"],
                        "status": user["status"],
                    }])
                return FakeResult([])

            if sql.startswith("UPDATE sessions s SET revoked_at = now() FROM users u"):
                token_hash = params[0]
                now = datetime.now(UTC)
                for session in self.sessions.values():
                    if session["refresh_token_hash"] != token_hash:
                        continue
                    user = self.users.get(session["user_id"])
                    if (
                        session["revoked_at"] is not None
                        or session["expires_at"] <= now
                        or user is None
                        or user["deleted_at"] is not None
                    ):
                        return FakeResult([])
                    session["revoked_at"] = now
                    return FakeResult([{"id": session["id"]}])
                return FakeResult([])

            if sql.startswith("SELECT u.id, u.display_name, u.email, u.system_role, u.status FROM sessions s JOIN users u"):
                session_id, user_id = params
                session = self.sessions.get(session_id)
                user = self.users.get(user_id)
                now = datetime.now(UTC)
                if (
                    session is None
                    or user is None
                    or session["user_id"] != user_id
                    or session["revoked_at"] is not None
                    or session["expires_at"] <= now
                    or user["deleted_at"] is not None
                ):
                    return FakeResult([])
                return FakeResult([user])

            if sql.startswith("INSERT INTO groups (name, invite_code)"):
                name, invite_code = params
                gid = uuid4()
                row = {"id": gid, "name": name, "invite_code": invite_code, "last_message_seq": 0}
                self.groups[gid] = row
                return FakeResult([{"id": gid, "name": name, "invite_code": invite_code}])

            if sql.startswith("INSERT INTO memberships (group_id, user_id, role) VALUES (%s, %s, 'owner')"):
                group_id, user_id = params
                mid = uuid4()
                row = {
                    "id": mid,
                    "group_id": group_id,
                    "user_id": user_id,
                    "role": "owner",
                    "joined_at": datetime.now(UTC),
                }
                self.memberships[(group_id, user_id)] = row
                return FakeResult([])

            if sql == "SELECT id FROM groups WHERE invite_code = %s":
                invite_code = params[0]
                rows = [{"id": g["id"]} for g in self.groups.values() if g["invite_code"] == invite_code]
                return FakeResult(rows)

            if sql.startswith("SELECT g.id, g.name, g.invite_code, m.role FROM groups g LEFT JOIN memberships m"):
                user_id, group_id = params
                group = self.groups.get(group_id)
                if group is None:
                    return FakeResult([])
                m = self.memberships.get((group_id, user_id))
                return FakeResult([{
                    "id": group["id"],
                    "name": group["name"],
                    "invite_code": group["invite_code"],
                    "role": m["role"] if m else None,
                }])

            if sql == "SELECT id FROM users WHERE id = %s AND deleted_at IS NULL FOR SHARE":
                uid = params[0]
                user = self.users.get(uid)
                if user is None or user["deleted_at"] is not None:
                    return FakeResult([])
                return FakeResult([{"id": uid}])

            if sql.startswith("INSERT INTO memberships (group_id, user_id, role) VALUES (%s, %s, 'member')"):
                group_id, user_id = params
                if (group_id, user_id) in self.memberships:
                    return FakeResult([])
                mid = uuid4()
                row = {
                    "id": mid,
                    "group_id": group_id,
                    "user_id": user_id,
                    "role": "member",
                    "joined_at": datetime.now(UTC),
                }
                self.memberships[(group_id, user_id)] = row
                return FakeResult([row])

            if sql.startswith("SELECT g.id, g.name, g.invite_code, m.role, m.joined_at FROM memberships m JOIN groups g"):
                user_id = params[0]
                limit = params[-1]
                rows = []
                for m in self.memberships.values():
                    if m["user_id"] != user_id:
                        continue
                    g = self.groups[m["group_id"]]
                    if len(params) == 5:
                        c_ts, _, c_id = params[1], params[2], params[3]
                        if not (m["joined_at"] < c_ts or (m["joined_at"] == c_ts and str(g["id"]) > str(c_id))):
                            continue
                    rows.append({
                        "id": g["id"],
                        "name": g["name"],
                        "invite_code": g["invite_code"],
                        "role": m["role"],
                        "joined_at": m["joined_at"],
                    })
                rows.sort(key=lambda r: (-r["joined_at"].timestamp(), str(r["id"])))
                return FakeResult(rows[:limit])

            if sql.startswith("SELECT m.id, m.group_id, m.user_id, m.role, m.joined_at, u.display_name, u.deleted_at FROM memberships m JOIN users u"):
                group_id = params[0]
                limit = params[-1]
                rows = []
                for m in self.memberships.values():
                    if m["group_id"] != group_id:
                        continue
                    if len(params) == 5:
                        c_ts, _, c_id = params[1], params[2], params[3]
                        if not (m["joined_at"] > c_ts or (m["joined_at"] == c_ts and str(m["id"]) > str(c_id))):
                            continue
                    u = self.users[m["user_id"]]
                    rows.append({
                        **m,
                        "display_name": u["display_name"],
                        "deleted_at": u["deleted_at"],
                    })
                rows.sort(key=lambda r: (r["joined_at"].timestamp(), str(r["id"])))
                return FakeResult(rows[:limit])

            if sql == "SELECT id FROM messages WHERE group_id = %s AND sender_type = 'user' AND id = ANY(%s)":
                group_id, wanted = params
                rows = [
                    {"id": mid}
                    for mid in wanted
                    if (message := self.messages.get(mid))
                    and message["group_id"] == group_id
                    and message["sender_type"] == "user"
                ]
                return FakeResult(rows)

            if sql.startswith("UPDATE groups SET last_message_seq = last_message_seq + 1"):
                group_id = params[0]
                self.groups[group_id]["last_message_seq"] += 1
                return FakeResult([{"last_message_seq": self.groups[group_id]["last_message_seq"]}])

            if sql.startswith("INSERT INTO messages (group_id, sender_id, text, reply_to_id, seq)"):
                group_id, sender_id, text, reply_to_id, seq = params
                mid = uuid4()
                row = {
                    "id": mid,
                    "group_id": group_id,
                    "sender_type": "user",
                    "sender_id": sender_id,
                    "text": text,
                    "reply_to_id": reply_to_id,
                    "seq": seq,
                    "sent_at": datetime.now(UTC),
                }
                self.messages[mid] = row
                return FakeResult([row])

            if sql == "SELECT id FROM messages WHERE group_id = %s AND id = ANY(%s)":
                group_id, wanted = params
                rows = [{"id": mid} for mid in wanted if (m := self.messages.get(mid)) and m["group_id"] == group_id]
                return FakeResult(rows)

            if sql.startswith("INSERT INTO analysis_runs"):
                user_id, group_id, trigger_id, focus_id, idem_key, payload_jsonb = params
                scope = (user_id, group_id, idem_key)
                if scope in self.analysis_runs:
                    return FakeResult([])
                rid = uuid4()
                row = {
                    "id": rid,
                    "requested_by": user_id,
                    "group_id": group_id,
                    "trigger_message_id": trigger_id,
                    "focus_message_id": focus_id,
                    "idempotency_key": idem_key,
                    "request_payload": dict(payload_jsonb.obj),
                    "status": "queued",
                }
                self.analysis_runs[scope] = row
                return FakeResult([{"id": rid, "status": "queued"}])

            if sql.startswith("SELECT id, status, request_payload = %s AS same_payload FROM analysis_runs"):
                payload_jsonb, user_id, group_id, idem_key = params
                row = self.analysis_runs.get((user_id, group_id, idem_key))
                if row is None:
                    return FakeResult([])
                return FakeResult([{
                    "id": row["id"],
                    "status": row["status"],
                    "same_payload": row["request_payload"] == dict(payload_jsonb.obj),
                }])

            if sql == "SELECT id, name, invite_code FROM groups WHERE id = %s FOR UPDATE":
                group = self.groups.get(params[0])
                if group is None:
                    return FakeResult([])
                return FakeResult([{
                    "id": group["id"],
                    "name": group["name"],
                    "invite_code": group["invite_code"],
                }])

            if sql == "SELECT id, group_id, user_id, role, joined_at FROM memberships WHERE group_id = %s AND user_id = %s":
                group_id, user_id = params
                m = self.memberships.get((group_id, user_id))
                return FakeResult([dict(m)] if m else [])

            if sql == "SELECT m.id, m.group_id, m.user_id, m.role, m.joined_at, u.display_name FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.group_id = %s AND m.user_id = %s AND u.deleted_at IS NULL":
                group_id, user_id = params
                m = self.memberships.get((group_id, user_id))
                if m is None:
                    return FakeResult([])
                u = self.users.get(user_id)
                if u is None or u["deleted_at"] is not None:
                    return FakeResult([])
                return FakeResult([{**m, "display_name": u["display_name"]}])

            if sql == "UPDATE memberships SET role = 'member' WHERE group_id = %s AND user_id = %s AND role = 'owner'":
                group_id, user_id = params
                m = self.memberships.get((group_id, user_id))
                if m and m["role"] == "owner":
                    m["role"] = "member"
                return FakeResult([])

            if sql == "UPDATE memberships SET role = 'owner' WHERE group_id = %s AND user_id = %s RETURNING id, group_id, user_id, role, joined_at":
                group_id, user_id = params
                if any(
                    existing["group_id"] == group_id and existing["role"] == "owner" and existing["user_id"] != user_id
                    for existing in self.memberships.values()
                ):
                    raise AssertionError("one_owner_per_group constraint violated")
                m = self.memberships.get((group_id, user_id))
                if m is None:
                    return FakeResult([])
                m["role"] = "owner"
                return FakeResult([dict(m)])

            if sql == "DELETE FROM memberships WHERE group_id = %s AND user_id = %s RETURNING id":
                group_id, user_id = params
                m = self.memberships.pop((group_id, user_id), None)
                return FakeResult([{"id": m["id"]}] if m else [])

            if sql == "SELECT count(*) AS count FROM memberships WHERE group_id = %s":
                group_id = params[0]
                count = sum(1 for m in self.memberships.values() if m["group_id"] == group_id)
                return FakeResult([{"count": count}])

            if sql == "UPDATE reminders SET status = 'cancelled', version = version + 1, updated_at = now() WHERE group_id = %s AND status = 'active'":
                group_id = params[0]
                for reminder in self.reminders.values():
                    if reminder["group_id"] == group_id and reminder["status"] == "active":
                        reminder["status"] = "cancelled"
                        reminder["version"] += 1
                return FakeResult([])

            if sql == "UPDATE user_calendar_events SET group_id = NULL, updated_at = now() WHERE group_id = %s":
                group_id = params[0]
                for event in self.user_calendar_events.values():
                    if event["group_id"] == group_id:
                        event["group_id"] = None
                return FakeResult([])

            if sql == "DELETE FROM reminders WHERE group_id = %s":
                group_id = params[0]
                for rid in [k for k, v in self.reminders.items() if v["group_id"] == group_id]:
                    self.reminders.pop(rid, None)
                return FakeResult([])

            if sql == "DELETE FROM analysis_runs WHERE group_id = %s":
                group_id = params[0]
                for key in [k for k, v in self.analysis_runs.items() if v["group_id"] == group_id]:
                    self.analysis_runs.pop(key, None)
                return FakeResult([])

            if sql == "UPDATE messages SET reply_to_id = NULL WHERE group_id = %s AND reply_to_id IS NOT NULL":
                group_id = params[0]
                for msg in self.messages.values():
                    if msg["group_id"] == group_id and msg.get("reply_to_id") is not None:
                        msg["reply_to_id"] = None
                return FakeResult([])

            if sql == "DELETE FROM messages WHERE group_id = %s":
                group_id = params[0]
                for mid in [k for k, v in self.messages.items() if v["group_id"] == group_id]:
                    self.messages.pop(mid, None)
                return FakeResult([])

            if sql == "DELETE FROM memberships WHERE group_id = %s":
                group_id = params[0]
                for key in [k for k, v in self.memberships.items() if v["group_id"] == group_id]:
                    self.memberships.pop(key, None)
                return FakeResult([])

            if sql == "DELETE FROM groups WHERE id = %s":
                self.groups.pop(params[0], None)
                return FakeResult([])

            if sql == "UPDATE groups SET name = %s WHERE id = %s RETURNING id, name, invite_code":
                new_name, group_id = params
                group = self.groups.get(group_id)
                if group is None:
                    return FakeResult([])
                group["name"] = new_name
                return FakeResult([{"id": group["id"], "name": group["name"], "invite_code": group["invite_code"]}])

            raise AssertionError(f"Unhandled SQL in FakeDatabase: {sql}")


@pytest.fixture()
def fake_db():
    db = FakeDatabase()

    def override_database():
        yield db

    app.dependency_overrides[database] = override_database
    app.openapi_schema = None
    yield db
    app.dependency_overrides.clear()
    app.openapi_schema = None


@pytest.fixture()
def client(fake_db):
    return TestClient(app)


def test_register_user_success_and_duplicate_conflict(client, fake_db):
    resp = client.post(
        "/api/v1/users",
        json={"displayName": "Alice", "email": "Alice@example.com", "password": "secret-password"},
    )
    assert resp.status_code == 201
    data = resp.json()
    assert set(data) == {"id", "displayName", "email", "systemRole", "status"}
    UUID(data["id"])
    assert data["displayName"] == "Alice"
    assert data["email"] == "alice@example.com"
    assert data["systemRole"] == "user"
    assert data["status"] == "active"

    stored = fake_db.users[UUID(data["id"])]
    assert stored["password_hash"] != "secret-password"
    assert passwords.verify(stored["password_hash"], "secret-password")

    # Login with newly registered account
    login_resp = client.post(
        "/api/v1/sessions",
        json={"email": "alice@example.com", "password": "secret-password"},
    )
    assert login_resp.status_code == 201

    # Duplicate email (case-insensitive) returns 409
    dup_resp = client.post(
        "/api/v1/users",
        json={"displayName": "Alice 2", "email": "ALICE@example.com", "password": "other"},
    )
    assert dup_resp.status_code == 409
    err = dup_resp.json()
    assert set(err) == {"code", "message", "requestId"}
    assert err["code"] == "CONFLICT"


def test_register_user_concurrent_duplicate_creates_single_account(client, fake_db):
    def register():
        return client.post(
            "/api/v1/users",
            json={"displayName": "Bob", "email": "bob@example.com", "password": "pw"},
        )

    with ThreadPoolExecutor(max_workers=2) as executor:
        responses = [f.result() for f in (executor.submit(register), executor.submit(register))]

    statuses = sorted(r.status_code for r in responses)
    assert statuses == [201, 409]
    assert len(fake_db.users) == 1


def test_register_user_validation_errors(client):
    for bad_body in [
        {"displayName": "", "email": "a@example.com", "password": "pw"},
        {"displayName": "A", "email": "not-an-email", "password": "pw"},
        {"displayName": "A", "email": "a@example.com", "password": ""},
        {"displayName": "A", "email": "a@example.com", "password": "pw", "extra": 1},
        {},
    ]:
        resp = client.post("/api/v1/users", json=bad_body)
        assert resp.status_code == 422
        err = resp.json()
        assert set(err) == {"code", "message", "requestId"}
        assert err["code"] == "VALIDATION_ERROR"


def test_openapi_exposes_implemented_endpoints(client):
    from app import analysis_runs, auth, rooms
    import yaml
    from app.main import spec_path

    spec = yaml.safe_load(spec_path.read_text(encoding="utf-8"))
    implemented = {
        (route.path.removeprefix("/api/v1"), method.lower())
        for router in (auth.router, rooms.router, analysis_runs.router)
        for route in router.routes
        if route.path.startswith("/api/v1/")
        for method in route.methods
    }
    assert ("/users", "post") in implemented
    assert ("/me", "get") in implemented
    assert ("/sessions/refresh", "post") in implemented
    assert ("/sessions/current", "delete") in implemented
    assert ("/memberships", "post") in implemented
    assert ("/me/groups", "get") in implemented
    assert ("/groups/{groupId}", "get") in implemented
    assert ("/groups/{groupId}", "patch") in implemented
    assert ("/groups/{groupId}/memberships", "get") in implemented
    assert ("/groups/{groupId}/memberships/me", "delete") in implemented
    assert ("/groups/{groupId}/memberships/{userId}", "delete") in implemented
    assert ("/groups/{groupId}/owner", "patch") in implemented
    assert ("/groups/{groupId}/analysis-runs", "post") in implemented
    assert spec["paths"]["/users"]["post"]["operationId"] == "registerUser"
    assert spec["paths"]["/me"]["get"]["operationId"] == "getMe"
    assert spec["paths"]["/sessions/refresh"]["post"]["operationId"] == "refreshSession"
    assert spec["paths"]["/sessions/current"]["delete"]["operationId"] == "deleteCurrentSession"
    assert spec["paths"]["/memberships"]["post"]["operationId"] == "joinGroup"
    assert spec["paths"]["/me/groups"]["get"]["operationId"] == "listMyGroups"
    assert spec["paths"]["/groups/{groupId}"]["get"]["operationId"] == "getGroup"
    assert spec["paths"]["/groups/{groupId}"]["patch"]["operationId"] == "updateGroup"
    assert spec["paths"]["/groups/{groupId}/memberships"]["get"]["operationId"] == "listGroupMembers"
    assert spec["paths"]["/groups/{groupId}/memberships/me"]["delete"]["operationId"] == "leaveGroup"
    assert spec["paths"]["/groups/{groupId}/memberships/{userId}"]["delete"]["operationId"] == "removeGroupMember"
    assert spec["paths"]["/groups/{groupId}/owner"]["patch"]["operationId"] == "transferGroupOwnership"
    assert spec["paths"]["/groups/{groupId}/analysis-runs"]["post"]["operationId"] == "createAnalysisRun"
    if all(hasattr(route, "path") for route in app.routes):
        live_spec = client.get("/openapi.json").json()
        assert "/users" in live_spec["paths"]
        assert "/me" in live_spec["paths"]
        assert "/sessions/refresh" in live_spec["paths"]
        assert "/sessions/current" in live_spec["paths"]
        assert "/memberships" in live_spec["paths"]
        assert "/me/groups" in live_spec["paths"]
        assert "/groups/{groupId}" in live_spec["paths"]
        assert "patch" in live_spec["paths"]["/groups/{groupId}"]
        assert "get" in live_spec["paths"]["/groups/{groupId}/memberships"]
        assert "delete" in live_spec["paths"]["/groups/{groupId}/memberships/me"]
        assert "delete" in live_spec["paths"]["/groups/{groupId}/memberships/{userId}"]
        assert "patch" in live_spec["paths"]["/groups/{groupId}/owner"]
        assert "post" in live_spec["paths"]["/groups/{groupId}/analysis-runs"]


def _register_and_login(client, email="user@example.com", display_name="User", password="pw"):
    reg = client.post("/api/v1/users", json={"displayName": display_name, "email": email, "password": password})
    assert reg.status_code == 201
    login = client.post("/api/v1/sessions", json={"email": email, "password": password})
    assert login.status_code == 201
    return login.json()["accessToken"], reg.json()


def test_get_me_success_and_auth_failures(client, fake_db):
    token, user = _register_and_login(client, "me@example.com", "Me User")

    resp = client.get("/api/v1/me", headers={"Authorization": f"Bearer {token}"})
    assert resp.status_code == 200
    assert resp.json() == user

    for headers in [{}, {"Authorization": "Bearer invalid.token.value"}]:
        unauth = client.get("/api/v1/me", headers=headers)
        assert unauth.status_code == 401
        assert unauth.json()["code"] == "UNAUTHENTICATED"

    # Revoked session returns 401
    session = next(iter(fake_db.sessions.values()))
    session["revoked_at"] = datetime.now(UTC)
    revoked_resp = client.get("/api/v1/me", headers={"Authorization": f"Bearer {token}"})
    assert revoked_resp.status_code == 401
    assert revoked_resp.json()["code"] == "UNAUTHENTICATED"

    # Admin can still view /me
    token2, admin_user = _register_and_login(client, "admin@example.com", "Admin User")
    fake_db.users[UUID(admin_user["id"])]["system_role"] = "admin"
    admin_resp = client.get("/api/v1/me", headers={"Authorization": f"Bearer {token2}"})
    assert admin_resp.status_code == 200
    assert admin_resp.json()["systemRole"] == "admin"


def test_refresh_session_rotates_token_and_rejects_invalid(client, fake_db):
    reg = client.post("/api/v1/users", json={"displayName": "Ref User", "email": "ref@example.com", "password": "pw"})
    assert reg.status_code == 201
    login = client.post("/api/v1/sessions", json={"email": "ref@example.com", "password": "pw"})
    assert login.status_code == 201
    old_access = login.json()["accessToken"]
    old_cookie = login.cookies.get("refreshToken")
    assert old_cookie

    # Refresh succeeds and rotates cookie
    client.cookies.set("refreshToken", old_cookie)
    ref_resp = client.post("/api/v1/sessions/refresh")
    assert ref_resp.status_code == 200
    body = ref_resp.json()
    assert set(body) == {"accessToken", "tokenType", "expiresIn", "user"}
    assert body["tokenType"] == "Bearer" and body["expiresIn"] > 0
    assert body["accessToken"] != old_access
    assert body["user"] == reg.json()
    set_cookie = ref_resp.headers.get("set-cookie", "")
    assert "refreshToken=" in set_cookie and "HttpOnly" in set_cookie
    new_cookie = ref_resp.cookies.get("refreshToken")
    assert new_cookie and new_cookie != old_cookie

    # Replaying old cookie fails with 401
    client.cookies.set("refreshToken", old_cookie)
    replay = client.post("/api/v1/sessions/refresh")
    assert replay.status_code == 401
    assert replay.json()["code"] == "UNAUTHENTICATED"

    # Missing or invalid cookie fails with 401
    client.cookies.clear()
    missing = client.post("/api/v1/sessions/refresh")
    assert missing.status_code == 401
    assert missing.json()["code"] == "UNAUTHENTICATED"

    client.cookies.set("refreshToken", "bogus-token")
    bogus = client.post("/api/v1/sessions/refresh")
    assert bogus.status_code == 401
    assert bogus.json()["code"] == "UNAUTHENTICATED"

    # Expired or revoked session fails with 401
    session = next(iter(fake_db.sessions.values()))
    session["expires_at"] = datetime.now(UTC) - timedelta(seconds=1)
    client.cookies.set("refreshToken", new_cookie)
    expired = client.post("/api/v1/sessions/refresh")
    assert expired.status_code == 401

    session["expires_at"] = datetime.now(UTC) + timedelta(days=7)
    session["revoked_at"] = datetime.now(UTC)
    revoked = client.post("/api/v1/sessions/refresh")
    assert revoked.status_code == 401


def test_refresh_session_issues_distinct_access_tokens_in_same_second(client, monkeypatch):
    fixed_now = datetime.now(UTC).replace(microsecond=0)

    class FixedDateTime:
        @classmethod
        def now(cls, tz=None):
            return fixed_now if tz is not None else fixed_now.replace(tzinfo=None)

    monkeypatch.setattr(auth_module, "datetime", FixedDateTime)

    reg = client.post("/api/v1/users", json={"displayName": "SameSec", "email": "samesec@example.com", "password": "pw"})
    assert reg.status_code == 201
    login = client.post("/api/v1/sessions", json={"email": "samesec@example.com", "password": "pw"})
    assert login.status_code == 201
    access_0 = login.json()["accessToken"]
    cookie_0 = login.cookies.get("refreshToken")
    assert cookie_0

    # Two consecutive refreshes within the exact same second must issue distinct access tokens
    client.cookies.set("refreshToken", cookie_0)
    first = client.post("/api/v1/sessions/refresh")
    assert first.status_code == 200
    access_1 = first.json()["accessToken"]
    cookie_1 = first.cookies.get("refreshToken")
    assert cookie_1 and cookie_1 != cookie_0
    assert access_1 != access_0

    client.cookies.set("refreshToken", cookie_1)
    second = client.post("/api/v1/sessions/refresh")
    assert second.status_code == 200
    access_2 = second.json()["accessToken"]
    cookie_2 = second.cookies.get("refreshToken")
    assert cookie_2 and cookie_2 != cookie_1
    assert access_2 != access_1
    assert access_2 != access_0

    # Rotated refresh tokens remain rejected with 401
    for stale_cookie in (cookie_0, cookie_1):
        client.cookies.set("refreshToken", stale_cookie)
        replay = client.post("/api/v1/sessions/refresh")
        assert replay.status_code == 401
        assert replay.json()["code"] == "UNAUTHENTICATED"

    # Latest access token works for authenticated endpoints
    me_resp = client.get("/api/v1/me", headers={"Authorization": f"Bearer {access_2}"})
    assert me_resp.status_code == 200
    assert me_resp.json()["email"] == "samesec@example.com"


def test_delete_current_session_revokes_session_and_clears_cookie(client):
    reg = client.post("/api/v1/users", json={"displayName": "Out User", "email": "out@example.com", "password": "pw"})
    assert reg.status_code == 201
    login = client.post("/api/v1/sessions", json={"email": "out@example.com", "password": "pw"})
    assert login.status_code == 201
    access_token = login.json()["accessToken"]
    refresh_cookie = login.cookies.get("refreshToken")

    # Missing cookie fails with 401
    client.cookies.clear()
    missing = client.delete("/api/v1/sessions/current")
    assert missing.status_code == 401
    assert missing.json()["code"] == "UNAUTHENTICATED"

    # Valid logout returns 204, clears cookie, and revokes session
    client.cookies.set("refreshToken", refresh_cookie)
    logout = client.delete("/api/v1/sessions/current")
    assert logout.status_code == 204
    assert logout.content == b""
    set_cookie = logout.headers.get("set-cookie", "")
    assert "refreshToken=" in set_cookie and "Max-Age=0" in set_cookie

    # Access token of revoked session is rejected
    me_resp = client.get("/api/v1/me", headers={"Authorization": f"Bearer {access_token}"})
    assert me_resp.status_code == 401
    assert me_resp.json()["code"] == "UNAUTHENTICATED"

    # Reusing revoked refresh cookie for logout or refresh returns 401
    client.cookies.set("refreshToken", refresh_cookie)
    assert client.delete("/api/v1/sessions/current").status_code == 401
    assert client.post("/api/v1/sessions/refresh").status_code == 401


def test_join_group_by_invite_code(client, fake_db):
    owner_token, _ = _register_and_login(client, "owner@example.com", "Owner")
    joiner_token, joiner = _register_and_login(client, "joiner@example.com", "Joiner")
    admin_token, admin = _register_and_login(client, "admin2@example.com", "Admin")
    fake_db.users[UUID(admin["id"])]["system_role"] = "admin"

    group_resp = client.post(
        "/api/v1/groups",
        headers={"Authorization": f"Bearer {owner_token}"},
        json={"name": "Invite Room"},
    )
    assert group_resp.status_code == 201
    group = group_resp.json()
    invite_code = group["inviteCode"]

    # Unauthenticated and admin checks
    assert client.post("/api/v1/memberships", json={"inviteCode": invite_code}).status_code == 401
    assert client.post(
        "/api/v1/memberships",
        headers={"Authorization": f"Bearer {admin_token}"},
        json={"inviteCode": invite_code},
    ).status_code == 403

    # Invalid inviteCode returns 404
    not_found_resp = client.post(
        "/api/v1/memberships",
        headers={"Authorization": f"Bearer {joiner_token}"},
        json={"inviteCode": "non-existent-code"},
    )
    assert not_found_resp.status_code == 404
    assert not_found_resp.json()["code"] == "NOT_FOUND"

    # Validation error returns 422
    assert client.post(
        "/api/v1/memberships",
        headers={"Authorization": f"Bearer {joiner_token}"},
        json={"inviteCode": ""},
    ).status_code == 422

    # Concurrent join by same user creates only one membership and returns 201 + 409
    def join():
        return client.post(
            "/api/v1/memberships",
            headers={"Authorization": f"Bearer {joiner_token}"},
            json={"inviteCode": invite_code},
        )

    with ThreadPoolExecutor(max_workers=2) as executor:
        responses = [f.result() for f in (executor.submit(join), executor.submit(join))]

    assert sorted(r.status_code for r in responses) == [201, 409]
    created = next(r.json() for r in responses if r.status_code == 201)
    assert set(created) == {"id", "groupId", "userId", "role", "joinedAt"}
    assert created["groupId"] == group["id"]
    assert created["userId"] == joiner["id"]
    assert created["role"] == "member"
    assert len(fake_db.memberships) == 2

    # Owner joining own room returns 409
    dup_owner = client.post(
        "/api/v1/memberships",
        headers={"Authorization": f"Bearer {owner_token}"},
        json={"inviteCode": invite_code},
    )
    assert dup_owner.status_code == 409
    assert dup_owner.json()["code"] == "CONFLICT"


def test_list_my_groups_ordering_pagination_and_isolation(client, fake_db):
    owner_token, _ = _register_and_login(client, "gowner@example.com", "Owner")
    member_token, member = _register_and_login(client, "gmember@example.com", "Member")
    other_token, _ = _register_and_login(client, "gother@example.com", "Other")

    # Create 3 rooms as owner, add member by userId to first 2, and create 1 room as other
    g1 = client.post("/api/v1/groups", headers={"Authorization": f"Bearer {owner_token}"}, json={"name": "Room 1"}).json()
    g2 = client.post("/api/v1/groups", headers={"Authorization": f"Bearer {owner_token}"}, json={"name": "Room 2"}).json()
    g3 = client.post("/api/v1/groups", headers={"Authorization": f"Bearer {owner_token}"}, json={"name": "Room 3"}).json()
    client.post("/api/v1/groups", headers={"Authorization": f"Bearer {other_token}"}, json={"name": "Other Room"})

    assert client.post(
        f"/api/v1/groups/{g1['id']}/memberships",
        headers={"Authorization": f"Bearer {owner_token}"},
        json={"userId": member["id"]},
    ).status_code == 201
    assert client.post(
        f"/api/v1/groups/{g2['id']}/memberships",
        headers={"Authorization": f"Bearer {owner_token}"},
        json={"userId": member["id"]},
    ).status_code == 201

    # Adjust joined_at timestamps deterministically, including a tie for secondary id ASC ordering
    t_old = datetime(2026, 11, 1, 10, 0, tzinfo=UTC)
    t_new = datetime(2026, 11, 2, 10, 0, tzinfo=UTC)
    fake_db.memberships[(UUID(g1["id"]), UUID(member["id"]))]["joined_at"] = t_old
    fake_db.memberships[(UUID(g2["id"]), UUID(member["id"]))]["joined_at"] = t_new

    # Member sees g2 (newest) then g1 (older), no inviteCode, and does NOT see g3 or Other Room
    page1 = client.get("/api/v1/me/groups?limit=1", headers={"Authorization": f"Bearer {member_token}"})
    assert page1.status_code == 200
    p1_data = page1.json()
    assert len(p1_data["items"]) == 1
    assert p1_data["items"][0] == {"id": g2["id"], "name": "Room 2", "myRole": "member"}
    assert "inviteCode" not in p1_data["items"][0]
    assert p1_data["nextCursor"] is not None

    page2 = client.get(
        f"/api/v1/me/groups?limit=1&cursor={p1_data['nextCursor']}",
        headers={"Authorization": f"Bearer {member_token}"},
    )
    assert page2.status_code == 200
    assert page2.json() == {"items": [{"id": g1["id"], "name": "Room 1", "myRole": "member"}], "nextCursor": None}

    # Owner sees inviteCode in their list
    owner_groups = client.get("/api/v1/me/groups", headers={"Authorization": f"Bearer {owner_token}"}).json()
    assert len(owner_groups["items"]) == 3
    assert all(item["myRole"] == "owner" and "inviteCode" in item for item in owner_groups["items"])

    # Tie-breaker: same joined_at -> ID ASC
    uid = next(u["id"] for u in fake_db.users.values() if u["email"] == "gowner@example.com")
    for gid in (UUID(g1["id"]), UUID(g2["id"]), UUID(g3["id"])):
        fake_db.memberships[(gid, uid)]["joined_at"] = t_new
    tied = client.get("/api/v1/me/groups", headers={"Authorization": f"Bearer {owner_token}"}).json()
    assert [item["id"] for item in tied["items"]] == sorted([g1["id"], g2["id"], g3["id"]])

    # Invalid query params return 400 INVALID_QUERY
    for bad_qs in ["limit=0", "limit=101", "cursor=", "cursor=not-valid"]:
        bad = client.get(f"/api/v1/me/groups?{bad_qs}", headers={"Authorization": f"Bearer {member_token}"})
        assert bad.status_code == 400
        assert bad.json()["code"] == "INVALID_QUERY"


def test_get_group_detail_permissions_and_invite_code(client):
    owner_token, _ = _register_and_login(client, "downer@example.com", "Owner")
    member_token, member = _register_and_login(client, "dmember@example.com", "Member")
    outsider_token, _ = _register_and_login(client, "doutsider@example.com", "Outsider")

    group = client.post(
        "/api/v1/groups",
        headers={"Authorization": f"Bearer {owner_token}"},
        json={"name": "Detail Room"},
    ).json()
    client.post(
        f"/api/v1/groups/{group['id']}/memberships",
        headers={"Authorization": f"Bearer {owner_token}"},
        json={"userId": member["id"]},
    )

    # Owner gets 200 with myRole=owner and inviteCode
    owner_resp = client.get(f"/api/v1/groups/{group['id']}", headers={"Authorization": f"Bearer {owner_token}"})
    assert owner_resp.status_code == 200
    assert owner_resp.json() == group

    # Member gets 200 with myRole=member and NO inviteCode
    member_resp = client.get(f"/api/v1/groups/{group['id']}", headers={"Authorization": f"Bearer {member_token}"})
    assert member_resp.status_code == 200
    assert member_resp.json() == {"id": group["id"], "name": "Detail Room", "myRole": "member"}
    assert "inviteCode" not in member_resp.json()

    # Outsider gets 403
    outsider_resp = client.get(f"/api/v1/groups/{group['id']}", headers={"Authorization": f"Bearer {outsider_token}"})
    assert outsider_resp.status_code == 403
    assert outsider_resp.json()["code"] == "FORBIDDEN"

    # Non-existent or malformed groupId gets 404
    for missing_id in [str(uuid4()), "not-a-uuid"]:
        missing_resp = client.get(f"/api/v1/groups/{missing_id}", headers={"Authorization": f"Bearer {owner_token}"})
        assert missing_resp.status_code == 404
        assert missing_resp.json()["code"] == "NOT_FOUND"


def test_list_group_members_pagination_permissions_and_deleted_user(client, fake_db):
    owner_token, owner = _register_and_login(client, "mowner@example.com", "Owner Display")
    m1_token, m1 = _register_and_login(client, "m1@example.com", "Member One")
    _, m2 = _register_and_login(client, "m2@example.com", "Deleted Member")
    outsider_token, _ = _register_and_login(client, "moutsider@example.com", "Outsider")

    group = client.post(
        "/api/v1/groups",
        headers={"Authorization": f"Bearer {owner_token}"},
        json={"name": "Members Room"},
    ).json()
    gid = UUID(group["id"])
    client.post(f"/api/v1/groups/{gid}/memberships", headers={"Authorization": f"Bearer {owner_token}"}, json={"userId": m1["id"]})
    client.post(f"/api/v1/groups/{gid}/memberships", headers={"Authorization": f"Bearer {owner_token}"}, json={"userId": m2["id"]})

    t1 = datetime(2026, 11, 1, 9, 0, tzinfo=UTC)
    t2 = datetime(2026, 11, 1, 10, 0, tzinfo=UTC)
    t3 = datetime(2026, 11, 1, 11, 0, tzinfo=UTC)
    fake_db.memberships[(gid, UUID(owner["id"]))]["joined_at"] = t1
    fake_db.memberships[(gid, UUID(m1["id"]))]["joined_at"] = t2
    fake_db.memberships[(gid, UUID(m2["id"]))]["joined_at"] = t3
    fake_db.users[UUID(m2["id"])]["deleted_at"] = datetime.now(UTC)

    # Outsider gets 403, missing room gets 404
    assert client.get(f"/api/v1/groups/{gid}/memberships", headers={"Authorization": f"Bearer {outsider_token}"}).status_code == 403
    assert client.get(f"/api/v1/groups/{uuid4()}/memberships", headers={"Authorization": f"Bearer {owner_token}"}).status_code == 404

    # Page 1 (limit=2) returns owner and m1 in joined_at ASC order with displayName
    page1 = client.get(f"/api/v1/groups/{gid}/memberships?limit=2", headers={"Authorization": f"Bearer {m1_token}"})
    assert page1.status_code == 200
    p1 = page1.json()
    assert len(p1["items"]) == 2
    assert p1["items"][0]["userId"] == owner["id"]
    assert p1["items"][0]["role"] == "owner"
    assert p1["items"][0]["displayName"] == "Owner Display"
    assert p1["items"][1]["userId"] == m1["id"]
    assert p1["items"][1]["role"] == "member"
    assert p1["items"][1]["displayName"] == "Member One"
    assert p1["nextCursor"] is not None

    # Page 2 returns deleted member with fallback displayName
    page2 = client.get(
        f"/api/v1/groups/{gid}/memberships?limit=2&cursor={p1['nextCursor']}",
        headers={"Authorization": f"Bearer {m1_token}"},
    )
    assert page2.status_code == 200
    p2 = page2.json()
    assert len(p2["items"]) == 1
    assert p2["items"][0]["userId"] == m2["id"]
    assert p2["items"][0]["displayName"] == "Người dùng ứng dụng"
    assert p2["nextCursor"] is None

    # Invalid query params return 400
    assert client.get(f"/api/v1/groups/{gid}/memberships?limit=0", headers={"Authorization": f"Bearer {m1_token}"}).status_code == 400
    assert client.get(f"/api/v1/groups/{gid}/memberships?cursor=bad", headers={"Authorization": f"Bearer {m1_token}"}).status_code == 400


def test_create_analysis_run_contract_idempotency_and_errors(client, fake_db):
    owner_token, _ = _register_and_login(client, "aiowner@example.com", "AI Owner")
    member_token, member = _register_and_login(client, "aimember@example.com", "AI Member")
    outsider_token, _ = _register_and_login(client, "aioutsider@example.com", "AI Outsider")

    group = client.post(
        "/api/v1/groups",
        headers={"Authorization": f"Bearer {owner_token}"},
        json={"name": "AI Room"},
    ).json()
    gid = group["id"]
    client.post(f"/api/v1/groups/{gid}/memberships", headers={"Authorization": f"Bearer {owner_token}"}, json={"userId": member["id"]})

    msg1 = client.post(
        f"/api/v1/groups/{gid}/messages",
        headers={"Authorization": f"Bearer {owner_token}"},
        json={"text": "Họp nhóm lúc 10h ngày 10/12"},
    ).json()
    msg2 = client.post(
        f"/api/v1/groups/{gid}/messages",
        headers={"Authorization": f"Bearer {owner_token}"},
        json={"text": "@AI tạo lịch nhắc nhé"},
    ).json()

    other_group = client.post(
        "/api/v1/groups",
        headers={"Authorization": f"Bearer {outsider_token}"},
        json={"name": "Other Room"},
    ).json()
    other_msg = client.post(
        f"/api/v1/groups/{other_group['id']}/messages",
        headers={"Authorization": f"Bearer {outsider_token}"},
        json={"text": "Tin phòng khác"},
    ).json()

    url = f"/api/v1/groups/{gid}/analysis-runs"
    accepted = client.post(
        url,
        headers={"Authorization": f"Bearer {owner_token}", "Idempotency-Key": "idem-01"},
        json={"triggerMessageId": msg2["id"].upper()},
    )
    assert accepted.status_code == 202
    body = accepted.json()
    assert set(body) == {"id", "status"} and body["status"] == "queued"
    UUID(body["id"])
    assert accepted.headers["location"] == f"/api/v1/groups/{gid}/analysis-runs/{body['id']}"

    # Replay with equivalent normalized UUID returns same run without inserting another
    replay = client.post(
        url,
        headers={"Authorization": f"Bearer {owner_token}", "Idempotency-Key": "idem-01"},
        json={"triggerMessageId": msg2["id"].replace("-", "")},
    )
    assert replay.status_code == 202 and replay.json() == body
    assert len(fake_db.analysis_runs) == 1

    # Different account with same key creates independent run
    member_accepted = client.post(
        url,
        headers={"Authorization": f"Bearer {member_token}", "Idempotency-Key": "idem-01"},
        json={"triggerMessageId": msg2["id"]},
    )
    assert member_accepted.status_code == 202 and member_accepted.json()["id"] != body["id"]

    # Same key with different payload -> 409 CONFLICT
    conflict = client.post(
        url,
        headers={"Authorization": f"Bearer {owner_token}", "Idempotency-Key": "idem-01"},
        json={"triggerMessageId": msg2["id"], "focusMessageId": msg1["id"]},
    )
    assert conflict.status_code == 409
    err = conflict.json()
    assert set(err) == {"code", "message", "requestId"} and err["code"] == "CONFLICT"
    UUID(err["requestId"])

    # Auth, permission, missing room, and validation errors
    assert client.post(url, headers={"Idempotency-Key": "k"}, json={"triggerMessageId": msg2["id"]}).status_code == 401
    assert client.post(
        url,
        headers={"Authorization": f"Bearer {outsider_token}", "Idempotency-Key": "k"},
        json={"triggerMessageId": msg2["id"]},
    ).status_code == 403
    assert client.post(
        f"/api/v1/groups/{uuid4()}/analysis-runs",
        headers={"Authorization": f"Bearer {owner_token}", "Idempotency-Key": "k"},
        json={"triggerMessageId": msg2["id"]},
    ).status_code == 404
    for headers, bad_payload in [
        ({"Authorization": f"Bearer {owner_token}"}, {"triggerMessageId": msg2["id"]}),
        ({"Authorization": f"Bearer {owner_token}", "Idempotency-Key": ""}, {"triggerMessageId": msg2["id"]}),
        ({"Authorization": f"Bearer {owner_token}", "Idempotency-Key": "x" * 129}, {"triggerMessageId": msg2["id"]}),
        ({"Authorization": f"Bearer {owner_token}", "Idempotency-Key": "k2"}, {"triggerMessageId": other_msg["id"]}),
        ({"Authorization": f"Bearer {owner_token}", "Idempotency-Key": "k3"}, {"triggerMessageId": msg2["id"], "focusMessageId": None}),
        ({"Authorization": f"Bearer {owner_token}", "Idempotency-Key": "k4"}, {"triggerMessageId": msg2["id"], "extra": 1}),
    ]:
        bad = client.post(url, headers=headers, json=bad_payload)
        assert bad.status_code == 422
        assert bad.json()["code"] == "VALIDATION_ERROR"


def test_markdown_contract_matches_openapi_parity():
    import re
    import yaml

    docs = Path(__file__).resolve().parents[1] / "docs"
    spec = yaml.safe_load((docs / "api/openapi.yaml").read_text(encoding="utf-8"))
    non_admin = {p: ops for p, ops in spec["paths"].items() if not p.startswith("/admin/")}
    assert sum(map(len, non_admin.values())) == 27
    assert sum(map(len, spec["paths"].values())) == 31

    rows = {}
    for line in (docs / "03-api-contract.md").read_text(encoding="utf-8").splitlines():
        op = re.search(r"`(GET|POST|PATCH|DELETE) /api/v1([^\s`]+)`", line)
        if op and line.startswith("|"):
            columns = line.split("|")
            rows[(op[1], op[2])] = set(re.findall(r"`(\d{3})`", " ".join(columns[-3:-1])))

    assert len(rows) == 31
    for path, methods in spec["paths"].items():
        for method, operation in methods.items():
            assert rows[(method.upper(), path)] == set(operation["responses"])


def test_owner_remove_member_and_auto_delete_singleton_room(client, fake_db):
    owner_token, owner = _register_and_login(client, "kowner@example.com", "Owner")
    m1_token, m1 = _register_and_login(client, "km1@example.com", "Member 1")
    m2_token, m2 = _register_and_login(client, "km2@example.com", "Member 2")
    outsider_token, outsider = _register_and_login(client, "kout@example.com", "Outsider")

    group = client.post(
        "/api/v1/groups",
        headers={"Authorization": f"Bearer {owner_token}"},
        json={"name": "Kick Room"},
    ).json()
    gid = group["id"]
    for uid in (m1["id"], m2["id"]):
        assert client.post(
            f"/api/v1/groups/{gid}/memberships",
            headers={"Authorization": f"Bearer {owner_token}"},
            json={"userId": uid},
        ).status_code == 201

    # Seed message, analysis run, reminder, and personal calendar event linked to the group
    msg = client.post(
        f"/api/v1/groups/{gid}/messages",
        headers={"Authorization": f"Bearer {owner_token}"},
        json={"text": "@AI nhắc họp"},
    ).json()
    assert client.post(
        f"/api/v1/groups/{gid}/analysis-runs",
        headers={"Authorization": f"Bearer {owner_token}", "Idempotency-Key": "kick-run"},
        json={"triggerMessageId": msg["id"]},
    ).status_code == 202
    rid = uuid4()
    fake_db.reminders[rid] = {"id": rid, "group_id": UUID(gid), "status": "active", "version": 1}
    eid = uuid4()
    fake_db.user_calendar_events[eid] = {"id": eid, "user_id": UUID(owner["id"]), "group_id": UUID(gid)}

    # Non-owner and outsider cannot kick -> 403
    assert client.delete(
        f"/api/v1/groups/{gid}/memberships/{m2['id']}",
        headers={"Authorization": f"Bearer {m1_token}"},
    ).status_code == 403
    assert client.delete(
        f"/api/v1/groups/{gid}/memberships/{m2['id']}",
        headers={"Authorization": f"Bearer {outsider_token}"},
    ).status_code == 403

    # Owner cannot kick self -> 409
    self_kick = client.delete(
        f"/api/v1/groups/{gid}/memberships/{owner['id']}",
        headers={"Authorization": f"Bearer {owner_token}"},
    )
    assert self_kick.status_code == 409
    assert self_kick.json()["code"] == "CONFLICT"

    # Non-member or malformed userId -> 404
    for bad_uid in (outsider["id"], str(uuid4()), "not-a-uuid"):
        resp = client.delete(
            f"/api/v1/groups/{gid}/memberships/{bad_uid}",
            headers={"Authorization": f"Bearer {owner_token}"},
        )
        assert resp.status_code == 404

    # 3 members -> kick m1 leaves 2 members, room stays alive
    kick_1 = client.delete(
        f"/api/v1/groups/{gid}/memberships/{m1['id']}",
        headers={"Authorization": f"Bearer {owner_token}"},
    )
    assert kick_1.status_code == 200
    assert kick_1.json() == {
        "groupId": gid,
        "removedUserId": m1["id"],
        "groupDeleted": False,
        "remainingMemberCount": 2,
    }
    assert client.get(f"/api/v1/groups/{gid}", headers={"Authorization": f"Bearer {m1_token}"}).status_code == 403

    # Kicked user can rejoin via invite code
    rejoin = client.post(
        "/api/v1/memberships",
        headers={"Authorization": f"Bearer {m1_token}"},
        json={"inviteCode": group["inviteCode"]},
    )
    assert rejoin.status_code == 201

    # Kick m1 again -> 2 members left
    assert client.delete(
        f"/api/v1/groups/{gid}/memberships/{m1['id']}",
        headers={"Authorization": f"Bearer {owner_token}"},
    ).json()["groupDeleted"] is False

    # Kick last other member m2 -> 1 member left -> room auto-deleted
    kick_2 = client.delete(
        f"/api/v1/groups/{gid}/memberships/{m2['id']}",
        headers={"Authorization": f"Bearer {owner_token}"},
    )
    assert kick_2.status_code == 200
    assert kick_2.json() == {
        "groupId": gid,
        "removedUserId": m2["id"],
        "groupDeleted": True,
        "remainingMemberCount": 0,
    }

    assert UUID(gid) not in fake_db.groups
    assert len(fake_db.messages) == 0
    assert len(fake_db.analysis_runs) == 0
    assert len(fake_db.reminders) == 0
    assert fake_db.user_calendar_events[eid]["group_id"] is None
    assert client.get(f"/api/v1/groups/{gid}", headers={"Authorization": f"Bearer {owner_token}"}).status_code == 404
    assert client.get("/api/v1/me/groups", headers={"Authorization": f"Bearer {owner_token}"}).json()["items"] == []
    assert client.get("/api/v1/me/groups", headers={"Authorization": f"Bearer {m2_token}"}).json()["items"] == []


def test_transfer_ownership_and_leave_room_flows(client, fake_db):
    owner_token, owner = _register_and_login(client, "towner@example.com", "Initial Owner")
    m1_token, m1 = _register_and_login(client, "tm1@example.com", "Member One")
    m2_token, m2 = _register_and_login(client, "tm2@example.com", "Member Two")
    outsider_token, outsider = _register_and_login(client, "tout@example.com", "Outsider")
    _, deleted_member = _register_and_login(client, "tdel@example.com", "Deleted Member")

    group = client.post(
        "/api/v1/groups",
        headers={"Authorization": f"Bearer {owner_token}"},
        json={"name": "Transfer Room"},
    ).json()
    gid = group["id"]
    for uid in (m1["id"], m2["id"], deleted_member["id"]):
        assert client.post(
            f"/api/v1/groups/{gid}/memberships",
            headers={"Authorization": f"Bearer {owner_token}"},
            json={"userId": uid},
        ).status_code == 201

    fake_db.users[UUID(deleted_member["id"])]["deleted_at"] = datetime.now(UTC)

    # Non-owner and outsider cannot transfer -> 403
    assert client.patch(
        f"/api/v1/groups/{gid}/owner",
        headers={"Authorization": f"Bearer {m1_token}"},
        json={"userId": m2["id"]},
    ).status_code == 403
    assert client.patch(
        f"/api/v1/groups/{gid}/owner",
        headers={"Authorization": f"Bearer {outsider_token}"},
        json={"userId": m1["id"]},
    ).status_code == 403

    # Self-transfer -> 409
    self_transfer = client.patch(
        f"/api/v1/groups/{gid}/owner",
        headers={"Authorization": f"Bearer {owner_token}"},
        json={"userId": owner["id"]},
    )
    assert self_transfer.status_code == 409
    assert self_transfer.json()["code"] == "CONFLICT"

    # Non-member or deleted user -> 404
    assert client.patch(
        f"/api/v1/groups/{gid}/owner",
        headers={"Authorization": f"Bearer {owner_token}"},
        json={"userId": outsider["id"]},
    ).status_code == 404
    assert client.patch(
        f"/api/v1/groups/{gid}/owner",
        headers={"Authorization": f"Bearer {owner_token}"},
        json={"userId": deleted_member["id"]},
    ).status_code == 404

    # Invalid body -> 422
    for bad_body in ({}, {"userId": "bad-uuid"}, {"userId": m1["id"], "extra": 1}):
        assert client.patch(
            f"/api/v1/groups/{gid}/owner",
            headers={"Authorization": f"Bearer {owner_token}"},
            json=bad_body,
        ).status_code == 422

    # Owner cannot leave directly before transferring -> 409
    owner_leave_err = client.delete(
        f"/api/v1/groups/{gid}/memberships/me",
        headers={"Authorization": f"Bearer {owner_token}"},
    )
    assert owner_leave_err.status_code == 409
    assert owner_leave_err.json()["code"] == "CONFLICT"

    # Outsider cannot leave -> 403; nonexistent room -> 404
    assert client.delete(
        f"/api/v1/groups/{gid}/memberships/me",
        headers={"Authorization": f"Bearer {outsider_token}"},
    ).status_code == 403
    assert client.delete(
        f"/api/v1/groups/{uuid4()}/memberships/me",
        headers={"Authorization": f"Bearer {owner_token}"},
    ).status_code == 404

    # Remove soft-deleted member first so 3 active members remain
    assert client.delete(
        f"/api/v1/groups/{gid}/memberships/{deleted_member['id']}",
        headers={"Authorization": f"Bearer {owner_token}"},
    ).status_code == 200

    # Transfer ownership from owner -> m1
    transferred = client.patch(
        f"/api/v1/groups/{gid}/owner",
        headers={"Authorization": f"Bearer {owner_token}"},
        json={"userId": m1["id"]},
    )
    assert transferred.status_code == 200
    t_body = transferred.json()
    assert t_body["groupId"] == gid
    assert t_body["userId"] == m1["id"]
    assert t_body["role"] == "owner"
    assert t_body["displayName"] == "Member One"

    # New owner gets inviteCode; old owner becomes member without inviteCode
    m1_group = client.get(f"/api/v1/groups/{gid}", headers={"Authorization": f"Bearer {m1_token}"}).json()
    old_owner_group = client.get(f"/api/v1/groups/{gid}", headers={"Authorization": f"Bearer {owner_token}"}).json()
    assert m1_group["myRole"] == "owner" and "inviteCode" in m1_group
    assert old_owner_group["myRole"] == "member" and "inviteCode" not in old_owner_group

    # Old owner can no longer kick/transfer -> 403
    assert client.delete(
        f"/api/v1/groups/{gid}/memberships/{m2['id']}",
        headers={"Authorization": f"Bearer {owner_token}"},
    ).status_code == 403

    # m2 (non-owner) leaves 3-person room -> 2 remaining, room stays
    m2_leave = client.delete(
        f"/api/v1/groups/{gid}/memberships/me",
        headers={"Authorization": f"Bearer {m2_token}"},
    )
    assert m2_leave.status_code == 200
    assert m2_leave.json() == {
        "groupId": gid,
        "removedUserId": m2["id"],
        "groupDeleted": False,
        "remainingMemberCount": 2,
    }
    assert client.get(f"/api/v1/groups/{gid}", headers={"Authorization": f"Bearer {m2_token}"}).status_code == 403

    # Former owner (now member) leaves 2-person room -> 1 left -> room auto-deleted
    former_owner_leave = client.delete(
        f"/api/v1/groups/{gid}/memberships/me",
        headers={"Authorization": f"Bearer {owner_token}"},
    )
    assert former_owner_leave.status_code == 200
    assert former_owner_leave.json() == {
        "groupId": gid,
        "removedUserId": owner["id"],
        "groupDeleted": True,
        "remainingMemberCount": 0,
    }
    assert UUID(gid) not in fake_db.groups
    assert client.get(f"/api/v1/groups/{gid}", headers={"Authorization": f"Bearer {m1_token}"}).status_code == 404


def test_owner_rename_group_permissions_and_validation(client):
    owner_token, _ = _register_and_login(client, "rowner@example.com", "Owner")
    member_token, member = _register_and_login(client, "rmember@example.com", "Member")
    outsider_token, _ = _register_and_login(client, "routsider@example.com", "Outsider")

    group = client.post(
        "/api/v1/groups",
        headers={"Authorization": f"Bearer {owner_token}"},
        json={"name": "Original Room"},
    ).json()
    gid = group["id"]
    assert client.post(
        f"/api/v1/groups/{gid}/memberships",
        headers={"Authorization": f"Bearer {owner_token}"},
        json={"userId": member["id"]},
    ).status_code == 201

    # Unauthenticated -> 401
    assert client.patch(f"/api/v1/groups/{gid}", json={"name": "New"}).status_code == 401

    # Member & outsider -> 403
    assert client.patch(
        f"/api/v1/groups/{gid}",
        headers={"Authorization": f"Bearer {member_token}"},
        json={"name": "New"},
    ).status_code == 403
    assert client.patch(
        f"/api/v1/groups/{gid}",
        headers={"Authorization": f"Bearer {outsider_token}"},
        json={"name": "New"},
    ).status_code == 403

    # Nonexistent / malformed groupId -> 404
    for missing in (str(uuid4()), "not-a-uuid"):
        assert client.patch(
            f"/api/v1/groups/{missing}",
            headers={"Authorization": f"Bearer {owner_token}"},
            json={"name": "New"},
        ).status_code == 404

    # Invalid body -> 422
    for bad_body in ({}, {"name": ""}, {"name": "   "}, {"name": "a" * 121}, {"name": "Valid", "extra": 1}):
        resp = client.patch(
            f"/api/v1/groups/{gid}",
            headers={"Authorization": f"Bearer {owner_token}"},
            json=bad_body,
        )
        assert resp.status_code == 422
        assert resp.json()["code"] == "VALIDATION_ERROR"

    # Owner renames with surrounding whitespace -> trimmed 200 response
    renamed = client.patch(
        f"/api/v1/groups/{gid}",
        headers={"Authorization": f"Bearer {owner_token}"},
        json={"name": "  Phòng Đã Đổi Tên  "},
    )
    assert renamed.status_code == 200
    assert renamed.json() == {
        "id": gid,
        "name": "Phòng Đã Đổi Tên",
        "myRole": "owner",
        "inviteCode": group["inviteCode"],
    }

    assert client.get(f"/api/v1/groups/{gid}", headers={"Authorization": f"Bearer {member_token}"}).json()["name"] == "Phòng Đã Đổi Tên"
    assert client.get("/api/v1/me/groups", headers={"Authorization": f"Bearer {member_token}"}).json()["items"][0]["name"] == "Phòng Đã Đổi Tên"
