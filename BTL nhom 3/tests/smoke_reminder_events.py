"""Capture three committed events during a Redis outage; verify them after recovery.

Run 'prepare' inside Core against the seeded test Gateway with test Redis stopped.
Start Redis and the outbox worker, then run 'verify' with the printed reminder ID.
"""
import argparse
from datetime import datetime
import json
import os
from pathlib import Path
import subprocess
import sys
import time
from uuid import uuid4

from redis import Redis

from smoke_analysis_runs import call, connect


def prepare(base):
    def login(name):
        status, _, session = call(base, "POST", "/api/v1/sessions", {
            "email": f"{name}@smartschedule.example.com", "password": os.environ["DEMO_PASSWORD"]})
        assert status == 201
        return session["accessToken"], session["user"]["id"]
    owner, owner_id = login("owner")
    member, member_id = login("member")
    _, _, room = call(base, "POST", "/api/v1/groups", {"name": "Checkpoint outbox"}, owner)
    path = f"/api/v1/groups/{room['id']}"
    _, _, msg = call(base, "POST", path + "/messages", {"text": "Chốt họp 10h ngày 10/12/2026, nhắc trước 15 phút."}, owner)
    status, headers, _ = call(base, "POST", path + "/analysis-runs", {"triggerMessageId": msg["id"]},
                              owner, {"Idempotency-Key": str(uuid4())})
    assert status == 202
    for _ in range(100):
        _, _, run = call(base, "GET", headers["Location"], token=owner)
        if run["status"] in ("completed", "failed"):
            break
        time.sleep(0.2)
    assert run["outcome"] == "scheduled", run
    rid = run["reminderId"]
    assert call(base, "POST", "/api/v1/memberships", {"inviteCode": room["inviteCode"]}, member)[0] == 201
    for version, change in [(1, {"startsAt": "2026-12-12T10:00:00+07:00"}), (2, {"status": "cancelled"})]:
        status, _, saved = call(base, "PATCH", path + "/reminders/" + rid, change, owner, {"If-Match": f'"v{version}"'})
        assert status == 200 and saved["version"] == version + 1
    with connect() as db:
        rows = db.execute("SELECT * FROM reminder_outbox WHERE reminder_id=%s ORDER BY version", (rid,)).fetchall()
    assert len(rows) == 3 and all(r["published_at"] is None for r in rows)
    assert rows[0]["payload"]["recipientUserIds"] == [owner_id]
    assert all(set(r["payload"]["recipientUserIds"]) == {owner_id, member_id} for r in rows[1:])
    print(json.dumps([r["payload"] for r in rows], indent=2))
    print("REMINDER_ID=" + rid)


def verify(rid):
    with connect() as db:
        rows = db.execute("SELECT * FROM reminder_outbox WHERE reminder_id=%s ORDER BY version", (rid,)).fetchall()
    assert len(rows) == 3 and all(r["published_at"] for r in rows)
    expected = [r["payload"] for r in rows]
    with Redis.from_url(os.getenv("REDIS_URL", "redis://redis:6379/0")) as queue:
        stream = [json.loads(entry[b"payload"]) for _, entry in queue.xrange("smartschedule:reminders")]
    assert [payload for payload in stream if payload["reminderId"] == rid] == expected
    assert [p["type"] for p in expected] == ["reminder.created", "reminder.updated", "reminder.cancelled"]
    assert datetime.fromisoformat(expected[1]["sendAt"]) == datetime.fromisoformat("2026-12-12T09:45:00+07:00")
    assert expected[2]["sendAt"] is None
    notification = Path(__file__).resolve().parents[1] / "services/notification"
    for payload in expected:
        subprocess.run([sys.executable, "-m", "worker", "--validate-event"], cwd=notification,
                       input=json.dumps(payload).encode(), check=True)
    print("PASS outbox recovery, snapshot and Notification validation")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("phase", choices=["prepare", "verify"])
    parser.add_argument("--base-url", default="http://gateway:8080")
    parser.add_argument("--reminder-id")
    args = parser.parse_args()
    if args.phase == "prepare":
        prepare(args.base_url)
    else:
        verify(args.reminder_id)
