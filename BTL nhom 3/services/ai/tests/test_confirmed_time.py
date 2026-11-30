import json
import sys
from datetime import datetime
from pathlib import Path
from uuid import UUID

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from analyzer import analyze_conversation  # noqa: E402
from main import analyze, app  # noqa: E402
from run_demo import run_case  # noqa: E402
from schemas import AnalyzeRequest, AnalyzeResult, Outcome, validate_pair  # noqa: E402

SAMPLES = Path(__file__).resolve().parents[1] / "samples"


def _load_sample(name: str) -> dict:
    return json.loads((SAMPLES / name).read_text(encoding="utf-8"))


def test_resolved_sample_matches_expected_contract():
    req = AnalyzeRequest(**_load_sample("resolved.request.json"))
    expected = AnalyzeResult(**_load_sample("resolved.response.json"))

    actual = analyze_conversation(req)
    validate_pair(req, actual)

    assert actual.outcome is Outcome.scheduled
    assert actual.question is None
    assert actual.reminder is not None
    assert actual.reminder.title == expected.reminder.title
    assert actual.reminder.startsAt == datetime.fromisoformat("2026-12-02T10:00:00+07:00")
    assert actual.reminder.timezone == "Asia/Ho_Chi_Minh"
    assert actual.reminder.leadMinutes == 15
    assert UUID("11000000-0000-4000-8000-000000000003") in actual.evidenceMessageIds
    assert actual.evidenceMessageIds == expected.evidenceMessageIds


def test_internal_analyze_endpoint_registered_and_returns_scheduled():
    paths = {route.path for route in app.routes}
    assert "/internal/analyze" in paths

    req = AnalyzeRequest(**_load_sample("resolved.request.json"))
    result = analyze(req)
    validate_pair(req, result)

    assert result.outcome is Outcome.scheduled
    assert result.reminder.startsAt == datetime.fromisoformat("2026-12-02T10:00:00+07:00")
    assert result.reminder.leadMinutes == 15
    assert UUID("11000000-0000-4000-8000-000000000003") in result.evidenceMessageIds


def test_confirmed_time_without_lead_minutes_returns_null():
    data = _load_sample("resolved.request.json")
    data["messages"][2]["text"] = "Chốt 10h ngày 02/12 nhé."
    req = AnalyzeRequest(**data)

    result = analyze_conversation(req)
    validate_pair(req, result)

    assert result.outcome is Outcome.scheduled
    assert result.reminder is not None
    assert result.reminder.startsAt == datetime.fromisoformat("2026-12-02T10:00:00+07:00")
    assert result.reminder.leadMinutes is None
    assert UUID("11000000-0000-4000-8000-000000000003") in result.evidenceMessageIds


def test_confirmed_message_without_repeated_time_inherits_latest_proposal():
    data = _load_sample("resolved.request.json")
    data["messages"][2]["text"] = "Chốt nhé, nhắc trước 15 phút."
    req = AnalyzeRequest(**data)

    result = analyze_conversation(req)
    validate_pair(req, result)

    assert result.outcome is Outcome.scheduled
    assert result.reminder is not None
    assert result.reminder.startsAt == datetime.fromisoformat("2026-12-02T10:00:00+07:00")
    assert result.reminder.leadMinutes == 15
    assert UUID("11000000-0000-4000-8000-000000000003") in result.evidenceMessageIds


def test_negated_confirmation_does_not_schedule():
    data = _load_sample("resolved.request.json")
    data["messages"][2]["text"] = "Chưa chốt 10h ngày 02/12 đâu."
    req = AnalyzeRequest(**data)

    result = analyze_conversation(req)
    validate_pair(req, result)

    assert result.outcome is Outcome.no_action
    assert result.reminder is None
    assert result.evidenceMessageIds == []


def test_run_demo_writes_valid_output_file(tmp_path):
    output_file = tmp_path / "resolved.result.json"
    payload = run_case(SAMPLES / "resolved.request.json", output_file)

    assert output_file.exists()
    written = json.loads(output_file.read_text(encoding="utf-8"))
    assert written == payload

    req = AnalyzeRequest(**_load_sample("resolved.request.json"))
    res = AnalyzeResult(**written)
    validate_pair(req, res)
    assert res.outcome is Outcome.scheduled
    assert res.reminder.startsAt == datetime.fromisoformat("2026-12-02T10:00:00+07:00")
    assert res.reminder.leadMinutes == 15
