from io import BytesIO
from pathlib import Path

from test_analysis_runs_postgres import pg, world
from app import analysis_processor, analysis_queue


def test_wire_schema_matches_ai():
    services = Path(__file__).resolve().parents[1] / "services"
    assert (services / "core/app/ai_contract.py").read_text(encoding="utf-8") == (
        services / "ai/schemas.py").read_text(encoding="utf-8")


def test_invalid_ai_result_rolls_back_and_logs_request_id(world, monkeypatch, caplog):
    accepted = world.post(world.owner)
    url = accepted.headers["location"]
    assert world.client.get(url).status_code == 401
    assert world.client.get(url, headers=world.auth(world.outsider)).status_code == 403
    assert world.client.get(url.replace(world.group, world.group_b), headers=world.auth(world.outsider)).status_code == 404
    monkeypatch.setattr(analysis_processor, "urlopen", lambda *a, **k: BytesIO(b'{"outcome":"invalid"}'))
    assert analysis_queue.process_one(analysis_processor.process, world.connect) == "applied"
    response = world.client.get(url, headers=world.auth(world.member))
    body = response.json()
    assert response.status_code == 200 and body["status"] == "failed" and body["errorCode"]
    assert body["reminderId"] is None and body["question"] is None and body["outcome"] is None
    assert body["id"] in caplog.text and response.headers["X-Request-ID"] in caplog.text
    with world.connect() as db:
        assert db.execute("SELECT count(*) AS n FROM reminders").fetchone()["n"] == 0
        assert db.execute("SELECT count(*) AS n FROM messages WHERE sender_type='ai'").fetchone()["n"] == 0
