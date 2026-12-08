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
                {"from": "invalid"}, {"limit": 101}, {"limit": 0}, {"status": "unknown"}]:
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
