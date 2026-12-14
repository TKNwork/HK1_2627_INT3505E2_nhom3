"""Integration tests for user calendar APIs and manual room reminders."""

from uuid import uuid4

import pytest

from test_analysis_runs_postgres import pg, world
from test_core_storage_postgres import create_reminder, create_run


def test_personal_calendar_crud_isolation_and_pagination(world):
    owner_headers = world.auth(world.owner)
    member_headers = world.auth(world.member)
    outsider_headers = world.auth(world.outsider)

    # Create two personal events on different dates for owner
    ev1 = world.client.post(
        "/api/v1/me/calendar-events",
        headers=owner_headers,
        json={
            "title": "Chuẩn bị báo cáo cuối kỳ",
            "date": "2026-12-12",
            "time": "08:30",
            "timezone": "Asia/Ho_Chi_Minh",
            "category": "deadline",
            "priority": "high",
            "location": "Phòng 304",
            "note": "Rà soát tài liệu",
            "leadMinutes": 30,
            "groupId": world.group,
        },
    )
    assert ev1.status_code == 201, ev1.text
    d1 = ev1.json()
    assert d1["source"] == "manual"
    assert d1["groupName"] == "Phòng A"
    assert d1["done"] is False

    ev2 = world.client.post(
        "/api/v1/me/calendar-events",
        headers=owner_headers,
        json={"title": "Ôn tập kiến trúc", "date": "2026-12-13", "time": "14:00"},
    )
    assert ev2.status_code == 201
    d2 = ev2.json()

    # Outsider cannot link a group they do not belong to
    bad_group = world.client.post(
        "/api/v1/me/calendar-events",
        headers=outsider_headers,
        json={"title": "Lịch lậu", "date": "2026-12-12", "groupId": world.group},
    )
    assert bad_group.status_code == 403

    # Validation checks -> 422
    for bad_body in [
        {"title": "   ", "date": "2026-12-12"},
        {"title": "Bad date", "date": "2026-02-30"},
        {"title": "Bad time", "date": "2026-12-12", "time": "25:00"},
        {"title": "Bad tz", "date": "2026-12-12", "timezone": "Mars/Phobos"},
        {"title": "Bad cat", "date": "2026-12-12", "category": "invalid"},
    ]:
        resp = world.client.post("/api/v1/me/calendar-events", headers=owner_headers, json=bad_body)
        assert resp.status_code == 422 and resp.json()["code"] == "VALIDATION_ERROR"

    # Pagination on /me/calendar-events
    page1 = world.client.get("/api/v1/me/calendar-events", headers=owner_headers, params={"limit": 1})
    assert page1.status_code == 200
    assert [i["id"] for i in page1.json()["items"]] == [d1["id"]]
    cursor = page1.json()["nextCursor"]
    assert cursor

    page2 = world.client.get(
        "/api/v1/me/calendar-events",
        headers=owner_headers,
        params={"limit": 1, "cursor": cursor},
    )
    assert page2.status_code == 200
    assert [i["id"] for i in page2.json()["items"]] == [d2["id"]]
    assert page2.json()["nextCursor"] is None

    # Bad query params -> 400 INVALID_QUERY
    for bad_q in [
        {"from": "2026-12-15", "to": "2026-12-10"},
        {"from": "not-a-date"},
        {"cursor": "tampered.cursor"},
    ]:
        r = world.client.get("/api/v1/me/calendar-events", headers=owner_headers, params=bad_q)
        assert r.status_code == 400 and r.json()["code"] == "INVALID_QUERY"

    # User isolation: member does not see owner's personal events and gets 404 on PATCH/DELETE
    member_cal = world.client.get("/api/v1/me/calendar", headers=member_headers).json()
    assert member_cal["personalEvents"] == []

    assert (
        world.client.patch(
            f"/api/v1/me/calendar-events/{d1['id']}",
            headers=member_headers,
            json={"done": True},
        ).status_code
        == 404
    )
    assert (
        world.client.delete(
            f"/api/v1/me/calendar-events/{d1['id']}",
            headers=member_headers,
        ).status_code
        == 404
    )

    # Owner updates and deletes personal event
    assert (
        world.client.patch(
            f"/api/v1/me/calendar-events/{d1['id']}",
            headers=owner_headers,
            json={},
        ).status_code
        == 422
    )
    assert (
        world.client.patch(
            f"/api/v1/me/calendar-events/{d1['id']}",
            headers=owner_headers,
            json={"title": None},
        ).status_code
        == 422
    )

    patched = world.client.patch(
        f"/api/v1/me/calendar-events/{d1['id']}",
        headers=owner_headers,
        json={"done": True, "title": "Báo cáo đã xong", "time": "09:15"},
    )
    assert patched.status_code == 200
    assert patched.json()["done"] is True
    assert patched.json()["title"] == "Báo cáo đã xong"
    assert patched.json()["time"] == "09:15"

    deleted = world.client.delete(f"/api/v1/me/calendar-events/{d2['id']}", headers=owner_headers)
    assert deleted.status_code == 204
    remaining = world.client.get("/api/v1/me/calendar-events", headers=owner_headers).json()["items"]
    assert [item["id"] for item in remaining] == [d1["id"]]


def test_manual_room_reminder_and_aggregated_ai_calendar(world):
    owner_headers = world.auth(world.owner)
    member_headers = world.auth(world.member)
    outsider_headers = world.auth(world.outsider)

    # Member creates a manual room reminder (no AI run)
    manual_resp = world.client.post(
        f"/api/v1/groups/{world.group}/reminders",
        headers=member_headers,
        json={
            "title": "Họp tạo tay từ thành viên",
            "startsAt": "2026-12-14T10:00:00+07:00",
            "timezone": "Asia/Ho_Chi_Minh",
            "location": "Google Meet",
            "leadMinutes": 15,
        },
    )
    assert manual_resp.status_code == 201, manual_resp.text
    assert manual_resp.headers["etag"] == '"v1"'
    manual_reminder = manual_resp.json()
    assert set(manual_reminder) == {
        "id",
        "groupId",
        "title",
        "startsAt",
        "timezone",
        "location",
        "leadMinutes",
        "status",
        "version",
    }

    # Outsider cannot create manual room reminder -> 403; nonexistent room -> 404
    assert (
        world.client.post(
            f"/api/v1/groups/{world.group}/reminders",
            headers=outsider_headers,
            json={"title": "X", "startsAt": "2026-12-14T10:00:00+07:00"},
        ).status_code
        == 403
    )
    assert (
        world.client.post(
            f"/api/v1/groups/{uuid4()}/reminders",
            headers=owner_headers,
            json={"title": "X", "startsAt": "2026-12-14T10:00:00+07:00"},
        ).status_code
        == 404
    )

    # Seed an AI reminder in the same room
    with world.connect() as db:
        run_id = create_run(db, world.owner_id, world.group, world.trigger, key=str(uuid4()))
        db.execute(
            """UPDATE analysis_runs
               SET status = 'completed', outcome = 'scheduled',
                   evidence_message_ids = %s
               WHERE id = %s""",
            ([world.trigger], run_id),
        )
        ai_reminder = create_reminder(
            db,
            world.group,
            run_id,
            title="Họp chốt kiến trúc AI",
            starts_at="2026-12-15T03:00:00Z",
        )
        outbox = db.execute(
            "SELECT payload->>'type' AS kind, version FROM reminder_outbox WHERE reminder_id = %s",
            (manual_reminder["id"],),
        ).fetchall()
        assert [(r["kind"], r["version"]) for r in outbox] == [("reminder.created", 1)]

    # Aggregated GET /me/calendar returns both manual and AI room reminders with roles and metadata
    owner_cal = world.client.get("/api/v1/me/calendar", headers=owner_headers)
    assert owner_cal.status_code == 200
    owner_rooms = {r["id"]: r for r in owner_cal.json()["roomReminders"]}
    assert owner_rooms[manual_reminder["id"]]["origin"] == "manual"
    assert owner_rooms[manual_reminder["id"]]["myRole"] == "owner"
    assert owner_rooms[manual_reminder["id"]]["analysisRunId"] is None
    assert owner_rooms[str(ai_reminder["id"])]["origin"] == "ai"
    assert owner_rooms[str(ai_reminder["id"])]["analysisRunId"] == str(run_id)
    assert owner_rooms[str(ai_reminder["id"])]["evidenceMessageIds"] == [str(world.trigger)]

    # Source filtering works
    ai_only = world.client.get(
        "/api/v1/me/calendar",
        headers=member_headers,
        params={"source": "ai"},
    ).json()
    assert ai_only["personalEvents"] == []
    assert [r["id"] for r in ai_only["roomReminders"]] == [str(ai_reminder["id"])]
    assert ai_only["roomReminders"][0]["myRole"] == "member"

    # Outsider sees neither room reminder
    outsider_cal = world.client.get("/api/v1/me/calendar", headers=outsider_headers).json()
    assert outsider_cal["roomReminders"] == []


def test_legacy_iana_timezone_alias_accepted_and_canonicalized(world):
    owner_headers = world.auth(world.owner)

    ev = world.client.post(
        "/api/v1/me/calendar-events",
        headers=owner_headers,
        json={
            "title": "Họp múi giờ cũ",
            "date": "2026-12-20",
            "time": "09:00",
            "timezone": "Asia/Saigon",
        },
    )
    assert ev.status_code == 201, ev.text
    assert ev.json()["timezone"] == "Asia/Ho_Chi_Minh"

    reminder = world.client.post(
        f"/api/v1/groups/{world.group}/reminders",
        headers=owner_headers,
        json={
            "title": "Nhắc nhóm múi giờ cũ",
            "startsAt": "2026-12-20T09:00:00+07:00",
            "timezone": "Asia/Saigon",
            "leadMinutes": 15,
        },
    )
    assert reminder.status_code == 201, reminder.text
    assert reminder.json()["timezone"] == "Asia/Ho_Chi_Minh"
