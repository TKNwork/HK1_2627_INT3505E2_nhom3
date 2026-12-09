"""Issue #47 evidence: concurrent POST analysis-runs through Gateway + SQL run counts.

Run inside the Core container (needs DB_* env for the SQL counts) after migrate/seed:
    python /workspace/tests/smoke_analysis_runs.py --base-url http://<gateway>:8080
Tokens are never printed; Authorization is shown as "Bearer ***".
"""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import sys
import threading
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from uuid import UUID, uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "services" / "core"))
from app.database import connect  # noqa: E402

SHOWN_HEADERS = ("Location", "Content-Type", "Server")


def call(base, method, path, body=None, token=None, headers=None):
    all_headers = {"Content-Type": "application/json"}
    if token:
        all_headers["Authorization"] = f"Bearer {token}"
    all_headers.update(headers or {})
    data = json.dumps(body).encode() if body is not None else None
    try:
        response = urlopen(Request(base + path, data, all_headers, method=method), timeout=15)
    except HTTPError as error:
        response = error
    with response:
        raw = response.read()
        return response.status, {k: response.headers.get(k) for k in SHOWN_HEADERS if response.headers.get(k)}, \
            (json.loads(raw) if raw else None)


def show(label, request_headers, result):
    status, headers, body = result
    redacted = {k: ("Bearer ***" if k == "Authorization" else v) for k, v in request_headers.items()}
    print(f"{label}\n  request headers: {redacted}\n  -> HTTP {status} headers={headers}\n     body={body}")


def count_runs(group, key):
    with connect() as connection:
        return connection.execute(
            "SELECT count(*) AS n, array_agg(id::text) AS ids, array_agg(status) AS statuses "
            "FROM analysis_runs WHERE group_id = %s AND idempotency_key = %s", (group, key)).fetchone()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", required=True)
    args = parser.parse_args()
    base, password = args.base_url.rstrip("/"), os.environ["DEMO_PASSWORD"]

    def login(name):
        status, _, body = call(base, "POST", "/api/v1/sessions",
                               {"email": f"{name}@smartschedule.example.com", "password": password})
        assert status == 201, (status, body)
        return body["accessToken"]

    owner, member, outsider = login("owner"), login("member"), login("outsider")
    status, _, group = call(base, "POST", "/api/v1/groups", {"name": f"Issue 47 smoke {uuid4().hex[:6]}"}, owner)
    assert status == 201
    gid = group["id"]
    assert call(base, "POST", "/api/v1/memberships", {"inviteCode": group["inviteCode"]}, member)[0] == 201
    _, _, context = call(base, "POST", f"/api/v1/groups/{gid}/messages", {"text": "Mai họp lúc 10h"}, owner)
    _, _, trigger = call(base, "POST", f"/api/v1/groups/{gid}/messages",
                         {"text": "@AI nhắc cả nhóm họp 10h ngày 10/12"}, owner)
    path = f"/api/v1/groups/{gid}/analysis-runs"
    print(f"base={base} group={gid} trigger={trigger['id']} context={context['id']}")

    def race(key, bodies):
        barrier = threading.Barrier(len(bodies))

        def send(body):
            barrier.wait(timeout=10)
            return call(base, "POST", path, body, owner, {"Idempotency-Key": key})

        with ThreadPoolExecutor(len(bodies)) as pool:
            return list(pool.map(send, bodies))

    same_key = f"smoke-same-{uuid4().hex[:8]}"
    same = race(same_key, [{"triggerMessageId": trigger["id"]}] * 2)
    for i, result in enumerate(same, 1):
        show(f"[same key/same payload #{i}] POST {path}",
             {"Authorization": "x", "Idempotency-Key": same_key}, result)
    assert [r[0] for r in same] == [202, 202] and same[0][2]["id"] == same[1][2]["id"]
    assert same[0][1]["Location"] == f"{path}/{same[0][2]['id']}"
    row = count_runs(gid, same_key)
    print(f"  SQL: SELECT count(*) FROM analysis_runs WHERE group_id='{gid}' AND idempotency_key='{same_key}' "
          f"-> {row['n']} {row['ids']} {row['statuses']}")
    assert row["n"] == 1

    diff_key = f"smoke-diff-{uuid4().hex[:8]}"
    diff = race(diff_key, [{"triggerMessageId": trigger["id"]}, {"triggerMessageId": context["id"]}])
    for i, result in enumerate(diff, 1):
        show(f"[same key/different payload #{i}] POST {path}",
             {"Authorization": "x", "Idempotency-Key": diff_key}, result)
    assert sorted(r[0] for r in diff) == [202, 409]
    conflict = next(r for r in diff if r[0] == 409)[2]
    assert conflict["code"] == "CONFLICT" and UUID(conflict["requestId"])
    row = count_runs(gid, diff_key)
    print(f"  SQL count for key {diff_key} -> {row['n']} {row['ids']}")
    assert row["n"] == 1

    replay = call(base, "POST", path, {"triggerMessageId": trigger["id"]}, owner, {"Idempotency-Key": same_key})
    show("[sequential retry of first key]", {"Authorization": "x", "Idempotency-Key": same_key}, replay)
    assert replay[0] == 202 and replay[2]["id"] == same[0][2]["id"] and count_runs(gid, same_key)["n"] == 1

    member_run = call(base, "POST", path, {"triggerMessageId": trigger["id"]}, member, {"Idempotency-Key": same_key})
    show("[same key, other account]", {"Authorization": "x", "Idempotency-Key": same_key}, member_run)
    assert member_run[0] == 202 and member_run[2]["id"] != same[0][2]["id"]

    checks = [
        ("missing token", call(base, "POST", path, {"triggerMessageId": trigger["id"]}, None,
                               {"Idempotency-Key": "k"}), 401, "UNAUTHENTICATED"),
        ("outsider", call(base, "POST", path, {"triggerMessageId": trigger["id"]}, outsider,
                          {"Idempotency-Key": "k"}), 403, "FORBIDDEN"),
        ("unknown group", call(base, "POST", f"/api/v1/groups/{uuid4()}/analysis-runs",
                               {"triggerMessageId": trigger["id"]}, owner, {"Idempotency-Key": "k"}), 404, "NOT_FOUND"),
        ("missing Idempotency-Key", call(base, "POST", path, {"triggerMessageId": trigger["id"]}, owner),
         422, "VALIDATION_ERROR"),
        ("unknown trigger", call(base, "POST", path, {"triggerMessageId": str(uuid4())}, owner,
                                 {"Idempotency-Key": "k"}), 422, "VALIDATION_ERROR"),
    ]
    for label, (status, headers, body), expected, code in checks:
        print(f"[{label}] -> HTTP {status} {body}")
        assert status == expected and set(body) == {"code", "message", "requestId"} and body["code"] == code
        UUID(body["requestId"])
    with connect() as connection:
        total = connection.execute("SELECT count(*) AS n FROM analysis_runs WHERE group_id = %s", (gid,)).fetchone()
    print(f"SQL: SELECT count(*) FROM analysis_runs WHERE group_id='{gid}' -> {total['n']} (expected 3)")
    assert total["n"] == 3
    print("PASS issue #47 gateway smoke")


if __name__ == "__main__":
    main()
