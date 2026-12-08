from uuid import uuid4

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
    page = get(**params, cursor=cursor).json()
    assert [r["id"] for r in page["items"]] == ids[1:] and page["nextCursor"] is None
    for bad in [{"cursor": cursor}, {"cursor": "x"}, {"from": end, "to": first}, {"from": first, "to": first},
                {"from": "invalid"}, {"limit": 101}, {"limit": 0}, {"status": "unknown"}]:
        response = get(**bad)
        assert response.status_code == 400 and response.json()["code"] == "INVALID_QUERY"
    assert world.client.get(path).status_code == 401
    assert world.client.get(path, headers=world.auth(world.outsider)).status_code == 403
    assert world.client.get(path.replace(world.group, str(uuid4())), headers=world.auth(world.owner)).status_code == 404
