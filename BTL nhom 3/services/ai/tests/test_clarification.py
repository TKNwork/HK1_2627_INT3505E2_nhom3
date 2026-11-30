import json
import sys
from pathlib import Path
from uuid import UUID

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from analyzer import analyze_conversation  # noqa: E402
from main import analyze  # noqa: E402
from run_demo import run_case  # noqa: E402
from schemas import AnalyzeRequest, AnalyzeResult, Outcome, validate_pair  # noqa: E402

SAMPLES = Path(__file__).resolve().parents[1] / "samples"


def _load_sample(name: str) -> dict:
    return json.loads((SAMPLES / name).read_text(encoding="utf-8"))


def test_clarify_sample_matches_expected_contract():
    req = AnalyzeRequest(**_load_sample("clarify.request.json"))
    expected = AnalyzeResult(**_load_sample("clarify.response.json"))

    actual = analyze_conversation(req)
    validate_pair(req, actual)

    assert actual.outcome is Outcome.needs_clarification
    assert actual.reminder is None
    assert actual.question == expected.question
    assert actual.evidenceMessageIds == expected.evidenceMessageIds
    assert UUID("22000000-0000-4000-8000-000000000003") not in actual.evidenceMessageIds


def test_internal_analyze_endpoint_returns_needs_clarification():
    req = AnalyzeRequest(**_load_sample("clarify.request.json"))
    result = analyze(req)
    validate_pair(req, result)

    assert result.outcome is Outcome.needs_clarification
    assert result.reminder is None
    assert result.question == "Nhóm chọn họp lúc 8h30 hay 10h ngày 02/12?"
    assert result.evidenceMessageIds == [
        UUID("22000000-0000-4000-8000-000000000001"),
        UUID("22000000-0000-4000-8000-000000000002"),
    ]


def test_multiple_conflicting_times_without_date_asks_clarification():
    req = AnalyzeRequest(
        groupId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        triggerMessageId="33000000-0000-4000-8000-000000000004",
        timezone="Asia/Ho_Chi_Minh",
        messages=[
            {"id": "33000000-0000-4000-8000-000000000001", "seq": 1, "text": "Họp 8h30 nhé."},
            {"id": "33000000-0000-4000-8000-000000000002", "seq": 2, "text": "Mình rảnh 10h."},
            {"id": "33000000-0000-4000-8000-000000000003", "seq": 3, "text": "Hay 2h chiều đi."},
            {"id": "33000000-0000-4000-8000-000000000004", "seq": 4, "text": "@AI nhóm họp lúc nào?"},
        ],
    )

    result = analyze_conversation(req)
    validate_pair(req, result)

    assert result.outcome is Outcome.needs_clarification
    assert result.reminder is None
    assert result.question == "Nhóm chọn họp lúc 8h30, 10h hay 14h?"
    assert result.evidenceMessageIds == [
        UUID("33000000-0000-4000-8000-000000000001"),
        UUID("33000000-0000-4000-8000-000000000002"),
        UUID("33000000-0000-4000-8000-000000000003"),
    ]


def test_conflicting_dates_same_time_asks_clarification():
    req = AnalyzeRequest(
        groupId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        triggerMessageId="44000000-0000-4000-8000-000000000003",
        timezone="Asia/Ho_Chi_Minh",
        messages=[
            {"id": "44000000-0000-4000-8000-000000000001", "seq": 1, "text": "Họp ngày 02/12/2026 lúc 9h nhé?"},
            {"id": "44000000-0000-4000-8000-000000000002", "seq": 2, "text": "Đổi sang ngày 03/12/2026 được không?"},
            {"id": "44000000-0000-4000-8000-000000000003", "seq": 3, "text": "@AI tạo lịch họp giúp."},
        ],
    )

    result = analyze_conversation(req)
    validate_pair(req, result)

    assert result.outcome is Outcome.needs_clarification
    assert result.reminder is None
    assert result.question == "Nhóm chọn họp lúc 9h ngày 02/12 hay 03/12?"
    assert result.evidenceMessageIds == [
        UUID("44000000-0000-4000-8000-000000000001"),
        UUID("44000000-0000-4000-8000-000000000002"),
    ]


def test_single_proposal_without_confirmation_returns_no_action():
    req = AnalyzeRequest(
        groupId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        triggerMessageId="55000000-0000-4000-8000-000000000002",
        timezone="Asia/Ho_Chi_Minh",
        messages=[
            {"id": "55000000-0000-4000-8000-000000000001", "seq": 1, "text": "Họp ngày 02/12/2026 lúc 8h30 nhé?"},
            {"id": "55000000-0000-4000-8000-000000000002", "seq": 2, "text": "@AI kiểm tra giúp nhóm."},
        ],
    )

    result = analyze_conversation(req)
    validate_pair(req, result)

    assert result.outcome is Outcome.no_action
    assert result.reminder is None
    assert result.question is None
    assert result.evidenceMessageIds == []


def test_run_demo_writes_valid_clarify_output_file(tmp_path):
    output_file = tmp_path / "clarify.result.json"
    payload = run_case(SAMPLES / "clarify.request.json", output_file)

    assert output_file.exists()
    written = json.loads(output_file.read_text(encoding="utf-8"))
    assert written == payload

    req = AnalyzeRequest(**_load_sample("clarify.request.json"))
    res = AnalyzeResult(**written)
    validate_pair(req, res)
    assert res.outcome is Outcome.needs_clarification
    assert res.reminder is None
    assert res.question == "Nhóm chọn họp lúc 8h30 hay 10h ngày 02/12?"
