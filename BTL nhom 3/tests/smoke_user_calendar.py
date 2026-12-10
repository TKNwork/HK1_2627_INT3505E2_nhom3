"""Live Gateway smoke check for user calendar, manual room reminder, and AI chat schedule."""

import argparse
import json
import os
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from uuid import uuid4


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
        return (
            response.status,
            {k: response.headers.get(k) for k in ("Location", "ETag", "Content-Type") if response.headers.get(k)},
            (json.loads(raw) if raw else None),
        )


def main(base, wait_timeout=20):
    password = os.environ.get("DEMO_PASSWORD", "SmartSchedule-demo-13")

    def login(prefix):
        status, _, body = call(
            base,
            "POST",
            "/api/v1/sessions",
            {"email": f"{prefix}@smartschedule.example.com", "password": password},
        )
        assert status == 201, (status, body)
        return body["accessToken"], body["user"]

    owner_token, _ = login("owner")
    member_token, member_user = login("member")

    # 1. Create, update, complete, and check isolation on personal calendar events
    status, _, ev = call(
        base,
        "POST",
        "/api/v1/me/calendar-events",
        {
            "title": f"Smoke task {uuid4().hex[:6]}",
            "date": "2026-12-18",
            "time": "10:15",
            "category": "personal",
            "priority": "high",
            "location": "Home Office",
        },
        owner_token,
    )
    assert status == 201, (status, ev)

    status, _, patched = call(
        base,
        "PATCH",
        f"/api/v1/me/calendar-events/{ev['id']}",
        {"done": True, "time": "11:00"},
        owner_token,
    )
    assert status == 200 and patched["done"] is True and patched["time"] == "11:00"

    status, _, member_attempt = call(
        base,
        "PATCH",
        f"/api/v1/me/calendar-events/{ev['id']}",
        {"done": False},
        member_token,
    )
    assert status == 404, (status, member_attempt)

    # 2. Create a room and add member
    status, _, group = call(
        base,
        "POST",
        "/api/v1/groups",
        {"name": f"Calendar Smoke {uuid4().hex[:6]}"},
        owner_token,
    )
    assert status == 201
    gid = group["id"]

    status, _, _ = call(
        base,
        "POST",
        f"/api/v1/groups/{gid}/memberships",
        {"userId": member_user["id"]},
        owner_token,
    )
    assert status == 201

    # 3. Member creates a manual room reminder directly
    status, headers_m, manual_room_rem = call(
        base,
        "POST",
        f"/api/v1/groups/{gid}/reminders",
        {
            "title": "Họp nhóm tự tạo tay",
            "startsAt": "2026-12-19T09:30:00+07:00",
            "timezone": "Asia/Ho_Chi_Minh",
            "location": "Phòng 201",
            "leadMinutes": 15,
        },
        member_token,
    )
    assert status == 201 and headers_m.get("ETag") == '"v1"', (status, headers_m, manual_room_rem)

    # 4. Owner sends confirmed chat message & triggers AI analysis
    status, _, msg = call(
        base,
        "POST",
        f"/api/v1/groups/{gid}/messages",
        {"text": "Chốt họp nhóm lúc 14h ngày 20/12/2026 tại phòng 304 nhé mọi người."},
        owner_token,
    )
    assert status == 201

    status, headers, _ = call(
        base,
        "POST",
        f"/api/v1/groups/{gid}/analysis-runs",
        {"triggerMessageId": msg["id"]},
        owner_token,
        {"Idempotency-Key": str(uuid4())},
    )
    assert status == 202

    deadline = time.monotonic() + wait_timeout
    run = None
    while time.monotonic() < deadline:
        status, _, run = call(base, "GET", headers["Location"], token=owner_token)
        assert status == 200
        if run["status"] in ("completed", "failed"):
            break
        time.sleep(0.2)
    assert run and run["status"] == "completed" and run["outcome"] == "scheduled", run

    # 5. Verify /me/calendar aggregates personal event + manual room reminder + AI room reminder
    status, _, owner_cal = call(base, "GET", "/api/v1/me/calendar", token=owner_token)
    assert status == 200
    assert any(item["id"] == ev["id"] for item in owner_cal["personalEvents"])
    room_map = {r["id"]: r for r in owner_cal["roomReminders"]}
    assert room_map[manual_room_rem["id"]]["origin"] == "manual"
    assert room_map[run["reminderId"]]["origin"] == "ai"
    assert room_map[run["reminderId"]]["analysisRunId"] == run["id"]

    # Member does not see owner's personal event, but sees both room reminders
    status, _, member_cal = call(base, "GET", "/api/v1/me/calendar", token=member_token)
    assert status == 200
    assert not any(item["id"] == ev["id"] for item in member_cal["personalEvents"])
    member_room_ids = {r["id"] for r in member_cal["roomReminders"]}
    assert manual_room_rem["id"] in member_room_ids and run["reminderId"] in member_room_ids

    # 6. Cleanup personal event via DELETE
    status, _, _ = call(base, "DELETE", f"/api/v1/me/calendar-events/{ev['id']}", token=owner_token)
    assert status == 204
    print("smoke_user_calendar OK:", json.dumps({
        "personalEventId": ev["id"],
        "manualRoomReminderId": manual_room_rem["id"],
        "aiReminderId": run["reminderId"],
    }))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8080")
    parser.add_argument("--wait-timeout", type=float, default=20)
    args = parser.parse_args()
    main(args.base_url.rstrip("/"), args.wait_timeout)
