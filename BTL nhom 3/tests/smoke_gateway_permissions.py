"""Check permission to edit a synthetic room reminder via the local Gateway."""

import argparse
from contextlib import closing
from datetime import datetime, timezone
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import subprocess
from uuid import UUID, uuid4


REMINDER_FIELDS = (
    "id", "groupId", "title", "startsAt", "timezone", "location", "leadMinutes", "status", "version",
)


def request(conn, method, path, expected, *, body=None, token=None, if_match=None):
    headers = {}
    if body is not None:
        headers["Content-Type"] = "application/json"
    if token is not None:
        headers["Authorization"] = f"Bearer {token}"
    if if_match is not None:
        headers["If-Match"] = if_match
    conn.request(method, path, json.dumps(body) if body is not None else None, headers)
    response = conn.getresponse()
    data = response.read()
    if response.status != expected:
        raise RuntimeError(f"{method} {path}: expected HTTP {expected}, got HTTP {response.status}")
    return json.loads(data), response.headers


def login(conn, role, password):
    session, _ = request(conn, "POST", "/api/v1/sessions", 201, body={
        "email": f"{role}@smartschedule.example.com",
        "password": password,
    })
    return session["accessToken"]


def read_snapshot(conn, path, reminder_id, token):
    page, headers = request(conn, "GET", path, 200, token=token)
    if len(page["items"]) != 1 or page["items"][0]["id"] != reminder_id or page["nextCursor"] is not None:
        raise RuntimeError("Expected exactly one reminder in the isolated demo room")
    return {"httpStatus": 200, "server": headers.get("Server"), "reminder": page["items"][0]}


def run(conn, password):
    owner = login(conn, "owner", password)
    member = login(conn, "member", password)
    group, _ = request(conn, "POST", "/api/v1/groups", 201, token=owner, body={
        "name": f"Security review 106 {uuid4().hex[:8]}",
    })
    membership, _ = request(conn, "POST", "/api/v1/memberships", 201, token=member, body={
        "inviteCode": group["inviteCode"],
    })
    group_id = str(UUID(group["id"]))
    if group["myRole"] != "owner" or membership["role"] != "member" or membership["groupId"] != group_id:
        raise RuntimeError("Demo accounts must have owner and member roles in the same room")

    list_path = f"/api/v1/groups/{group_id}/reminders"
    created, headers = request(conn, "POST", list_path, 201, token=owner, body={
        "title": "Security review 106",
        "startsAt": "2030-01-02T09:00:00Z",
        "timezone": "Asia/Ho_Chi_Minh",
        "leadMinutes": 15,
    })
    reminder_id = str(UUID(created["id"]))
    etag = headers.get("ETag")
    if etag != '"v1"' or created["version"] != 1:
        raise RuntimeError("Expected a newly created reminder at version 1")
    patch_path = f"{list_path}/{reminder_id}"
    before = read_snapshot(conn, list_path, reminder_id, owner)
    if before["reminder"] != created or not (before["server"] or "").startswith("nginx"):
        raise RuntimeError("Expected the created reminder to be readable through Nginx Gateway")
    if read_snapshot(conn, list_path, reminder_id, member) != before:
        raise RuntimeError("Expected the member to be able to read the same reminder")

    proposed = {"startsAt": "2030-01-02T10:00:00Z"}
    cases = (
        ("no_session", "anonymous", None, proposed, 401, "UNAUTHENTICATED"),
        ("member_edit", "member", member, proposed, 403, "FORBIDDEN"),
        ("invalid_starts_at", "owner", owner, {"startsAt": "2030-01-02T10:00:00"}, 422, "VALIDATION_ERROR"),
    )
    denials = []
    for name, actor, token, body, status, code in cases:
        error, headers = request(conn, "PATCH", patch_path, status, token=token, body=body, if_match=etag)
        if set(error) != {"code", "message", "requestId"} or error["code"] != code:
            raise RuntimeError(f"{name}: expected the API error envelope with code {code}")
        after = read_snapshot(conn, list_path, reminder_id, owner)
        if after != before:
            raise RuntimeError(f"{name}: the room reminder changed after a rejected PATCH")
        denials.append({
            "case": name, "actor": actor, "ifMatch": etag, "payload": body,
            "httpStatus": status, "server": headers.get("Server"),
            "code": code, "requestId": str(UUID(error["requestId"])), "after": after,
        })

    updated, headers = request(conn, "PATCH", patch_path, 200, token=owner, body=proposed, if_match=etag)
    after_owner = read_snapshot(conn, list_path, reminder_id, owner)
    actual_time = datetime.fromisoformat(updated["startsAt"].replace("Z", "+00:00"))
    proposed_time = datetime.fromisoformat(proposed["startsAt"].replace("Z", "+00:00"))
    expected = {**created, "startsAt": updated["startsAt"], "version": 2}
    if (updated != expected or actual_time != proposed_time
            or after_owner["reminder"] != expected or headers.get("ETag") != '"v2"'):
        raise RuntimeError("Expected the same valid edit from the owner to succeed and persist as version 2")

    for snapshot in [before, *(denial["after"] for denial in denials), after_owner]:
        snapshot["reminder"] = {field: snapshot["reminder"][field] for field in REMINDER_FIELDS}
    return {
        "listPath": list_path, "patchPath": patch_path, "before": before,
        "memberReadHttpStatus": 200, "denials": denials,
        "ownerControl": {
            "httpStatus": 200, "ifMatch": etag, "payload": proposed,
            "etag": headers.get("ETag"), "after": after_owner,
        },
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8080, help="Local Gateway port")
    parser.add_argument("--output", required=True, type=Path, help="Path to a new JSON evidence file")
    args = parser.parse_args()
    if args.output.exists():
        parser.error("--output must point to a new file")
    password = os.environ.get("DEMO_PASSWORD")
    if not password:
        parser.error("Set DEMO_PASSWORD to the password used to seed the local stack")
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    if subprocess.check_output(["git", "status", "--porcelain", "--untracked-files=no"], text=True).strip():
        parser.error("Run from the clean checkout that supplies the running stack")
    with closing(HTTPConnection("127.0.0.1", args.port, timeout=15)) as conn:
        results = run(conn, password)
    evidence = {
        "commit": commit,
        "finishedAtUtc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "gateway": f"http://127.0.0.1:{args.port}",
        **results,
    }
    with args.output.open("x", encoding="utf-8", newline="\n") as output:
        json.dump(evidence, output, ensure_ascii=False, indent=2)
        output.write("\n")
    print("PASS: Gateway 401/403/422 preserved the reminder; the owner edit persisted at version 2.")


if __name__ == "__main__":
    main()
