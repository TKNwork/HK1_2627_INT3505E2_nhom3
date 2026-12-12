"""Real PostgreSQL integration tests for room member removal, ownership transfer, leave, and auto-delete."""

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4

from test_analysis_runs_postgres import pg, world  # noqa: F401
from test_core_storage_postgres import create_reminder, create_run


def test_postgres_ownership_transfer_and_auto_delete_cascade(world):
    owner_headers = world.auth(world.owner)
    member_headers = world.auth(world.member)

    # Seed reply-chain messages, analysis run, active reminder, and personal calendar event linked to world.group
    reply_msg = world.client.post(
        f"/api/v1/groups/{world.group}/messages",
        headers=member_headers,
        json={"text": "Trả lời tin gốc", "replyToId": world.context},
    )
    assert reply_msg.status_code == 201

    personal_ev = world.client.post(
        "/api/v1/me/calendar-events",
        headers=owner_headers,
        json={"title": "Lịch cá nhân gắn phòng", "date": "2026-12-20", "groupId": world.group},
    )
    assert personal_ev.status_code == 201
    personal_ev_id = personal_ev.json()["id"]

    with world.connect() as db:
        run_id = create_run(db, world.owner_id, world.group, world.trigger, key=str(uuid4()))
        db.execute(
            """UPDATE analysis_runs
               SET status = 'completed', outcome = 'scheduled', evidence_message_ids = %s
               WHERE id = %s""",
            ([world.trigger], run_id),
        )
        reminder = create_reminder(db, world.group, run_id, title="Lịch phòng sắp xóa")

    # Owner renames room -> 200; member tries -> 403
    assert world.client.patch(
        f"/api/v1/groups/{world.group}",
        headers=member_headers,
        json={"name": "Không có quyền"},
    ).status_code == 403
    renamed = world.client.patch(
        f"/api/v1/groups/{world.group}",
        headers=owner_headers,
        json={"name": "Phòng Đã Đổi Tên PG"},
    )
    assert renamed.status_code == 200
    assert renamed.json()["name"] == "Phòng Đã Đổi Tên PG"

    # Transfer ownership from owner -> member under real one_owner_per_group unique index
    transfer = world.client.patch(
        f"/api/v1/groups/{world.group}/owner",
        headers=owner_headers,
        json={"userId": world.member_id},
    )
    assert transfer.status_code == 200
    assert transfer.json()["role"] == "owner"
    assert transfer.json()["userId"] == world.member_id

    # Former owner (now member) leaves the 2-member room -> auto-deletes the room
    leave = world.client.delete(
        f"/api/v1/groups/{world.group}/memberships/me",
        headers=owner_headers,
    )
    assert leave.status_code == 200
    assert leave.json() == {
        "groupId": world.group,
        "removedUserId": world.owner_id,
        "groupDeleted": True,
        "remainingMemberCount": 0,
    }

    with world.connect() as db:
        assert db.execute("SELECT 1 FROM groups WHERE id = %s", (world.group,)).fetchone() is None
        assert db.execute("SELECT 1 FROM memberships WHERE group_id = %s", (world.group,)).fetchone() is None
        assert db.execute("SELECT 1 FROM messages WHERE group_id = %s", (world.group,)).fetchone() is None
        assert db.execute("SELECT 1 FROM analysis_runs WHERE group_id = %s", (world.group,)).fetchone() is None
        assert db.execute("SELECT 1 FROM reminders WHERE group_id = %s", (world.group,)).fetchone() is None

        # Cancelled outbox snapshot is preserved with sendAt=null for Notification worker
        outbox = db.execute(
            "SELECT payload FROM reminder_outbox WHERE reminder_id = %s ORDER BY version",
            (reminder["id"],),
        ).fetchall()
        assert [row["payload"]["type"] for row in outbox] == ["reminder.created", "reminder.cancelled"]
        assert outbox[-1]["payload"]["sendAt"] is None

        # Personal calendar event is preserved with group_id = NULL
        ev_row = db.execute(
            "SELECT id, group_id FROM user_calendar_events WHERE id = %s",
            (personal_ev_id,),
        ).fetchone()
        assert ev_row is not None and ev_row["group_id"] is None


def test_postgres_concurrent_kick_and_leave_auto_deletes_without_orphan(world):
    extra_token, extra_id = world.login("extra")
    assert world.client.post(
        f"/api/v1/groups/{world.group}/memberships",
        headers=world.auth(world.owner),
        json={"userId": extra_id},
    ).status_code == 201

    barrier = Barrier(2)

    def kick_member():
        barrier.wait(timeout=5)
        return world.client.delete(
            f"/api/v1/groups/{world.group}/memberships/{world.member_id}",
            headers=world.auth(world.owner),
        )

    def extra_leaves():
        barrier.wait(timeout=5)
        return world.client.delete(
            f"/api/v1/groups/{world.group}/memberships/me",
            headers=world.auth(extra_token),
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        r1, r2 = [f.result() for f in (pool.submit(kick_member), pool.submit(extra_leaves))]

    # First transaction leaves 2 members (200); second drops to 1 and auto-deletes (200) or sees deleted group (404)
    assert r1.status_code in (200, 404)
    assert r2.status_code in (200, 404)
    deleted_flags = [r.json()["groupDeleted"] for r in (r1, r2) if r.status_code == 200]
    assert deleted_flags.count(True) == 1

    with world.connect() as db:
        assert db.execute("SELECT 1 FROM groups WHERE id = %s", (world.group,)).fetchone() is None
        assert db.execute("SELECT 1 FROM memberships WHERE group_id = %s", (world.group,)).fetchone() is None


def test_postgres_concurrent_transfer_and_leave_preserves_invariants(world):
    extra_token, extra_id = world.login("extra2")
    assert world.client.post(
        f"/api/v1/groups/{world.group}/memberships",
        headers=world.auth(world.owner),
        json={"userId": extra_id},
    ).status_code == 201

    barrier = Barrier(2)

    def transfer_to_extra():
        barrier.wait(timeout=5)
        return world.client.patch(
            f"/api/v1/groups/{world.group}/owner",
            headers=world.auth(world.owner),
            json={"userId": extra_id},
        )

    def extra_leaves():
        barrier.wait(timeout=5)
        return world.client.delete(
            f"/api/v1/groups/{world.group}/memberships/me",
            headers=world.auth(extra_token),
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        r_transfer, r_leave = [
            f.result() for f in (pool.submit(transfer_to_extra), pool.submit(extra_leaves))
        ]

    # Either transfer ran first (200) and then extra became owner so leave returned 409,
    # OR extra left first (200) and then transfer could not find extra (404). No 500s or ownerless room!
    assert {r_transfer.status_code, r_leave.status_code} in ({200, 409}, {404, 200})
    with world.connect() as db:
        owners = db.execute(
            "SELECT user_id FROM memberships WHERE group_id = %s AND role = 'owner'",
            (world.group,),
        ).fetchall()
        assert len(owners) == 1
