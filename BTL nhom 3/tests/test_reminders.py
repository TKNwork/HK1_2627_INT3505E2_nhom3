from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4

import pytest

from test_analysis_runs_postgres import pg, world
from test_core_storage_postgres import create_reminder, create_run


def seed(world, **overrides):
    with world.connect() as db:
        run = create_run(db, world.owner_id, world.group, world.trigger, key=str(uuid4()))
        return create_reminder(db, world.group, run, **overrides)


def test_reminder_pages(world):
    path = f"/api/v1/groups/{world.group}/reminders"
    def get(**params):
        return world.client.get(path, params=params, headers=world.auth(world.member))
    assert get().json() == {"items": [], "nextCursor": None}
    first = "2026-12-10T10:00:00+07:00"
    end = "2026-12-10T11:00:00+07:00"
    ids = sorted(str(seed(world, starts_at=first)["id"]) for _ in range(2))
    seed(world, starts_at=end)
    seed(world, starts_at=first, status="cancelled")
    params = {"from": first, "to": end, "status": "active", "limit": 1}
    page = get(**params).json()
    assert [r["id"] for r in page["items"]] == ids[:1]
    cursor = page["nextCursor"]
    next_params = {**params, "from": "2026-12-10T03:00:00Z", "to": "2026-12-10T04:00:00Z"}
    page = get(**next_params, cursor=cursor).json()
    assert [r["id"] for r in page["items"]] == ids[1:] and page["nextCursor"] is None
    for bad in [{"cursor": cursor}, {"cursor": "x"}, {"from": end, "to": first}, {"from": first, "to": first},
                {"from": "invalid"}, {"from": "123"}, {"limit": 101}, {"limit": 0}, {"status": "unknown"}]:
        response = get(**bad)
        assert response.status_code == 400 and response.json()["code"] == "INVALID_QUERY"
    assert world.client.get(path).status_code == 401
    assert world.client.get(path, headers=world.auth(world.outsider)).status_code == 403
    assert world.client.get(path.replace(world.group, str(uuid4())), headers=world.auth(world.owner)).status_code == 404


@pytest.mark.parametrize("field", ["from", "to"])
@pytest.mark.parametrize("invalid", ["0", "4102444800", "2026-12-10T10:00:00", "2026-02-30T10:00:00Z"])
def test_reminder_time_filters_require_rfc3339_with_timezone(world, field, invalid):
    response = world.client.get(
        f"/api/v1/groups/{world.group}/reminders",
        params={field: invalid},
        headers=world.auth(world.member),
    )
    assert response.status_code == 400
    assert response.json()["code"] == "INVALID_QUERY"
    assert response.json()["requestId"]


def test_invalid_patch_time_preserves_schedule_and_version(world):
    initial = seed(world)
    path = f"/api/v1/groups/{world.group}/reminders"
    owner = world.auth(world.owner)
    before = world.client.get(path, headers=owner).json()["items"]
    response = world.client.patch(
        f"{path}/{initial['id']}",
        headers={**owner, "If-Match": '"v1"'},
        json={"startsAt": "2026-12-11T10:00:00+0700"},
    )
    assert response.status_code == 422
    assert response.json()["code"] == "VALIDATION_ERROR"
    assert response.json()["requestId"]
    assert world.client.get(path, headers=owner).json()["items"] == before


def test_owner_concurrent_patch(world):
    initial = seed(world)
    path = f"/api/v1/groups/{world.group}/reminders"
    url = f"{path}/{initial['id']}"
    change = {"startsAt": "2026-12-11T10:00:00+07:00"}
    owner = world.auth(world.owner)
    v1 = {**owner, "If-Match": '"v1"'}
    assert world.client.patch(url, json=change).status_code == 401
    assert world.client.patch(url, json=change, headers=world.auth(world.member)).status_code == 403
    assert world.client.patch(url.replace(world.group, world.group_b), json=change,
                              headers=world.auth(world.outsider)).status_code == 404
    assert world.client.patch(url, json=change, headers=owner).status_code == 428
    for bad in [{}, {"startsAt": 0}, {"startsAt": "no"}, {**change, "status": "cancelled"}, {"status": "active"}]:
        assert world.client.patch(url, json=bad, headers=v1).status_code == 422
    race = Barrier(2)
    def patch(_):
        race.wait(timeout=5)
        return world.client.patch(url, json=change, headers=v1)
    with ThreadPoolExecutor(2) as pool:
        ok, stale = sorted(pool.map(patch, range(2)), key=lambda r: r.status_code)
    assert ok.status_code == 200 and ok.headers["etag"] == '"v2"' and ok.json()["version"] == 2
    assert ok.json()["leadMinutes"] == initial["lead_minutes"]
    assert stale.status_code == 412 and stale.json()["code"] == "VERSION_MISMATCH"
    cancelled = world.client.patch(url, json={"status": "cancelled"}, headers={**owner, "If-Match": ok.headers["etag"]})
    assert cancelled.status_code == 200 and cancelled.headers["etag"] == '"v3"'
    stored = world.client.get(path, headers=world.auth(world.member)).json()["items"][0]
    assert stored == cancelled.json() and stored["status"] == "cancelled" and stored["version"] == 3
    with world.connect() as db:
        events = db.execute("SELECT version FROM reminder_outbox ORDER BY version").fetchall()
        assert [event["version"] for event in events] == [1, 2, 3]
        db.execute("UPDATE reminders SET version=version+1 WHERE id=%s", (initial["id"],))
        db.rollback()
        assert db.execute("SELECT count(*) AS n FROM reminder_outbox").fetchone()["n"] == 3
