import json
import sys
from pathlib import Path

import pytest
from pydantic import ValidationError

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from schemas import AnalyzeRequest, AnalyzeResult, validate_pair  # noqa: E402

SAMPLES = Path(__file__).resolve().parents[1] / "samples"


def load(name):
    return json.loads((SAMPLES / name).read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", ["resolved", "clarify"])
def test_samples_valid(case):
    req = AnalyzeRequest(**load(f"{case}.request.json"))
    res = AnalyzeResult(**load(f"{case}.response.json"))
    validate_pair(req, res)


def test_resolved_content():
    res = AnalyzeResult(**load("resolved.response.json"))
    assert res.reminder.leadMinutes == 15
    assert res.reminder.startsAt.utcoffset().total_seconds() == 7 * 3600


def test_lead_minutes_null_allowed():
    data = load("resolved.response.json")
    data["reminder"]["leadMinutes"] = None
    assert AnalyzeResult(**data).reminder.leadMinutes is None


def test_scheduled_requires_reminder():
    data = load("resolved.response.json")
    data["reminder"] = None
    with pytest.raises(ValidationError):
        AnalyzeResult(**data)


def test_clarification_requires_question():
    data = load("clarify.response.json")
    data["question"] = None
    with pytest.raises(ValidationError):
        AnalyzeResult(**data)


def test_no_action_must_be_empty():
    AnalyzeResult(outcome="no_action", evidenceMessageIds=[])
    with pytest.raises(ValidationError):
        AnalyzeResult(outcome="no_action", evidenceMessageIds=["22000000-0000-4000-8000-000000000001"])


def test_trigger_must_be_in_messages():
    data = load("resolved.request.json")
    data["triggerMessageId"] = "99000000-0000-4000-8000-000000000001"
    with pytest.raises(ValidationError):
        AnalyzeRequest(**data)


def test_evidence_must_belong_to_request():
    req = AnalyzeRequest(**load("resolved.request.json"))
    res = AnalyzeResult(**load("clarify.response.json"))
    with pytest.raises(ValueError):
        validate_pair(req, res)


def test_naive_starts_at_rejected():
    data = load("resolved.response.json")
    data["reminder"]["startsAt"] = "2026-12-02T10:00:00"
    with pytest.raises(ValidationError):
        AnalyzeResult(**data)


def test_bad_timezone_rejected():
    data = load("resolved.request.json")
    data["timezone"] = "Mars/Base"
    with pytest.raises(ValidationError):
        AnalyzeRequest(**data)
