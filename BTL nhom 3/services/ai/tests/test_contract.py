"""Kiểm thử hợp đồng Core–AI và ID bằng chứng (#63 / T14-A04).

Tách rõ 3 nhóm ca lỗi để bàn giao cách nhận biết cho Core (C03 #48):
- Nhóm A: Request sai hợp đồng -> ValidationError / HTTP 422 từ AI.
- Nhóm B: Response sai cấu trúc -> ValidationError khi kiểm chứng AnalyzeResult.
- Nhóm C: Response đúng cấu trúc nhưng evidenceMessageIds lạ -> ValueError ở
  validate_pair và HTTP 500 (code=INVALID_AI_OUTPUT) ở biên POST /internal/analyze.
"""
from __future__ import annotations

import copy
import json
import sys
from pathlib import Path
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import main as ai_main  # noqa: E402
from schemas import AnalyzeRequest, AnalyzeResult, Outcome, validate_pair  # noqa: E402

SAMPLES = Path(__file__).resolve().parents[1] / "samples"
VN_DATASET = json.loads((SAMPLES / "vn_dataset.json").read_text(encoding="utf-8"))
UNKNOWN_UUID = "99000000-0000-4000-8000-000000000099"
CLIENT = TestClient(ai_main.app, raise_server_exceptions=False)


def _load_sample(name: str) -> dict:
    return json.loads((SAMPLES / name).read_text(encoding="utf-8"))


def _asgi_request(method: str, path: str, payload: dict | None = None) -> tuple[int, dict]:
    """Gọi biên HTTP của FastAPI app qua TestClient."""
    response = CLIENT.request(method, path, json=payload)
    return response.status_code, response.json()


def _filter_core_messages(raw_core_messages: list[dict]) -> list[dict]:
    """Mô phỏng bước Core lọc bỏ senderType=ai và ánh xạ sang ConversationMessage."""
    return [
        {"id": msg["id"], "seq": msg["seq"], "text": msg["text"]}
        for msg in raw_core_messages
        if msg["senderType"] != "ai"
    ]


# ============================================================================
# NHÓM A — Request sai hợp đồng (ValidationError & HTTP 422)
# ============================================================================


def test_group_a_duplicate_seq_rejected():
    payload = _load_sample("resolved.request.json")
    payload["messages"][2]["seq"] = payload["messages"][1]["seq"]

    with pytest.raises(ValidationError):
        AnalyzeRequest(**payload)

    status, body = _asgi_request("POST", "/internal/analyze", payload)
    assert status == 422
    assert "detail" in body


def test_group_a_out_of_order_seq_rejected():
    payload = _load_sample("resolved.request.json")
    payload["messages"][1]["seq"], payload["messages"][2]["seq"] = (
        payload["messages"][2]["seq"],
        payload["messages"][1]["seq"],
    )

    with pytest.raises(ValidationError):
        AnalyzeRequest(**payload)

    status, _ = _asgi_request("POST", "/internal/analyze", payload)
    assert status == 422


@pytest.mark.parametrize("bad_seq", [0, -1])
def test_group_a_non_positive_seq_rejected(bad_seq: int):
    payload = _load_sample("resolved.request.json")
    payload["messages"][0]["seq"] = bad_seq

    with pytest.raises(ValidationError):
        AnalyzeRequest(**payload)

    status, _ = _asgi_request("POST", "/internal/analyze", payload)
    assert status == 422


def test_group_a_duplicate_message_id_rejected():
    payload = _load_sample("resolved.request.json")
    payload["messages"][1]["id"] = payload["messages"][0]["id"]

    with pytest.raises(ValidationError):
        AnalyzeRequest(**payload)

    status, _ = _asgi_request("POST", "/internal/analyze", payload)
    assert status == 422


@pytest.mark.parametrize("bad_tz", ["Mars/Base", "UTC+7", ""])
def test_group_a_invalid_iana_timezone_rejected(bad_tz: str):
    payload = _load_sample("resolved.request.json")
    payload["timezone"] = bad_tz

    with pytest.raises(ValidationError):
        AnalyzeRequest(**payload)

    status, _ = _asgi_request("POST", "/internal/analyze", payload)
    assert status == 422


def test_group_a_trigger_message_id_not_in_messages_rejected():
    payload = _load_sample("resolved.request.json")
    payload["triggerMessageId"] = UNKNOWN_UUID

    with pytest.raises(ValidationError):
        AnalyzeRequest(**payload)

    status, _ = _asgi_request("POST", "/internal/analyze", payload)
    assert status == 422


def test_group_a_focus_message_id_not_in_messages_rejected():
    payload = _load_sample("resolved.request.json")
    payload["focusMessageId"] = UNKNOWN_UUID

    with pytest.raises(ValidationError):
        AnalyzeRequest(**payload)

    status, _ = _asgi_request("POST", "/internal/analyze", payload)
    assert status == 422


def test_group_a_empty_messages_rejected():
    payload = _load_sample("resolved.request.json")
    payload["messages"] = []

    with pytest.raises(ValidationError):
        AnalyzeRequest(**payload)

    status, _ = _asgi_request("POST", "/internal/analyze", payload)
    assert status == 422


def test_group_a_extra_sender_type_field_rejected():
    """Nếu Core gửi nguyên tin nhắn có trường senderType chưa ánh xạ, AI chặn với 422."""
    payload = _load_sample("resolved.request.json")
    payload["messages"][0]["senderType"] = "ai"

    with pytest.raises(ValidationError):
        AnalyzeRequest(**payload)

    status, _ = _asgi_request("POST", "/internal/analyze", payload)
    assert status == 422


def test_group_a_core_filters_sender_type_ai_before_calling_ai():
    """Kiểm chứng quy tắc lọc senderType=ai phía Core: seq có khoảng nhảy vẫn hợp lệ."""
    raw_core_messages = [
        {
            "id": "11000000-0000-4000-8000-000000000001",
            "seq": 1,
            "senderType": "user",
            "text": "Họp ngày 02/12/2026 lúc 8h30 nhé?",
        },
        {
            "id": "11000000-0000-4000-8000-000000000099",
            "seq": 2,
            "senderType": "ai",
            "text": "Nhóm chọn họp lúc 8h30 hay 10h ngày 02/12?",
        },
        {
            "id": "11000000-0000-4000-8000-000000000003",
            "seq": 3,
            "senderType": "user",
            "text": "Chốt 10h ngày 02/12, nhắc trước 15 phút.",
        },
        {
            "id": "11000000-0000-4000-8000-000000000004",
            "seq": 4,
            "senderType": "user",
            "text": "@AI tạo lịch giúp nhóm.",
        },
    ]

    filtered = _filter_core_messages(raw_core_messages)
    assert [m["seq"] for m in filtered] == [1, 3, 4]

    valid_payload = {
        "groupId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        "triggerMessageId": "11000000-0000-4000-8000-000000000004",
        "timezone": "Asia/Ho_Chi_Minh",
        "messages": filtered,
    }
    status, body = _asgi_request("POST", "/internal/analyze", valid_payload)
    assert status == 200
    req = AnalyzeRequest(**valid_payload)
    res = AnalyzeResult(**body)
    validate_pair(req, res)
    assert res.outcome is Outcome.scheduled
    assert UUID("11000000-0000-4000-8000-000000000099") not in res.evidenceMessageIds

    # Nếu triggerMessageId lỡ trỏ vào tin senderType=ai đã bị lọc -> 422
    invalid_trigger_payload = copy.deepcopy(valid_payload)
    invalid_trigger_payload["triggerMessageId"] = "11000000-0000-4000-8000-000000000099"
    bad_status, _ = _asgi_request("POST", "/internal/analyze", invalid_trigger_payload)
    assert bad_status == 422


# ============================================================================
# NHÓM B — Response sai cấu trúc (AnalyzeResult -> ValidationError)
# ============================================================================


def test_group_b_scheduled_missing_reminder_rejected():
    data = _load_sample("resolved.response.json")
    data["reminder"] = None
    with pytest.raises(ValidationError):
        AnalyzeResult(**data)


def test_group_b_scheduled_with_question_rejected():
    data = _load_sample("resolved.response.json")
    data["question"] = "Hỏi thêm cho chắc?"
    with pytest.raises(ValidationError):
        AnalyzeResult(**data)


def test_group_b_scheduled_empty_evidence_rejected():
    data = _load_sample("resolved.response.json")
    data["evidenceMessageIds"] = []
    with pytest.raises(ValidationError):
        AnalyzeResult(**data)


@pytest.mark.parametrize("bad_question", [None, ""])
def test_group_b_clarify_missing_or_empty_question_rejected(bad_question):
    data = _load_sample("clarify.response.json")
    data["question"] = bad_question
    with pytest.raises(ValidationError):
        AnalyzeResult(**data)


def test_group_b_clarify_with_reminder_rejected():
    data = _load_sample("clarify.response.json")
    data["reminder"] = _load_sample("resolved.response.json")["reminder"]
    with pytest.raises(ValidationError):
        AnalyzeResult(**data)


def test_group_b_clarify_empty_evidence_rejected():
    data = _load_sample("clarify.response.json")
    data["evidenceMessageIds"] = []
    with pytest.raises(ValidationError):
        AnalyzeResult(**data)


def test_group_b_no_action_with_evidence_or_payload_rejected():
    with pytest.raises(ValidationError):
        AnalyzeResult(
            outcome="no_action",
            evidenceMessageIds=["11000000-0000-4000-8000-000000000001"],
            reminder=None,
            question=None,
        )

    with pytest.raises(ValidationError):
        AnalyzeResult(
            outcome="no_action",
            evidenceMessageIds=[],
            reminder=_load_sample("resolved.response.json")["reminder"],
            question=None,
        )

    with pytest.raises(ValidationError):
        AnalyzeResult(
            outcome="no_action",
            evidenceMessageIds=[],
            reminder=None,
            question="Không cần nhưng vẫn hỏi?",
        )


def test_group_b_starts_at_without_offset_rejected():
    data = _load_sample("resolved.response.json")
    data["reminder"]["startsAt"] = "2026-12-02T10:00:00"
    with pytest.raises(ValidationError):
        AnalyzeResult(**data)


def test_group_b_reminder_invalid_timezone_rejected():
    data = _load_sample("resolved.response.json")
    data["reminder"]["timezone"] = "Invalid/Zone"
    with pytest.raises(ValidationError):
        AnalyzeResult(**data)


@pytest.mark.parametrize("bad_lead", [-1, -15])
def test_group_b_negative_lead_minutes_rejected(bad_lead: int):
    data = _load_sample("resolved.response.json")
    data["reminder"]["leadMinutes"] = bad_lead
    with pytest.raises(ValidationError):
        AnalyzeResult(**data)


@pytest.mark.parametrize("valid_lead", [None, 0, 15])
def test_group_b_null_and_non_negative_lead_minutes_allowed(valid_lead):
    data = _load_sample("resolved.response.json")
    data["reminder"]["leadMinutes"] = valid_lead
    result = AnalyzeResult(**data)
    assert result.reminder is not None
    assert result.reminder.leadMinutes == valid_lead


def test_group_b_duplicate_evidence_ids_rejected():
    data = _load_sample("resolved.response.json")
    dup_id = data["evidenceMessageIds"][0]
    data["evidenceMessageIds"] = [dup_id, dup_id]
    with pytest.raises(ValidationError):
        AnalyzeResult(**data)


def test_group_b_extra_field_in_response_rejected():
    data = _load_sample("resolved.response.json")
    data["unexpectedField"] = "leak"
    with pytest.raises(ValidationError):
        AnalyzeResult(**data)


# ============================================================================
# NHÓM C — Response đúng cấu trúc nhưng evidenceMessageIds lạ
# ============================================================================


def test_group_c_scheduled_unknown_evidence_id_rejected_by_validate_pair():
    req = AnalyzeRequest(**_load_sample("resolved.request.json"))
    res_data = _load_sample("resolved.response.json")
    res_data["evidenceMessageIds"] = [UNKNOWN_UUID]
    res = AnalyzeResult(**res_data)  # Đúng cấu trúc Nhóm B

    with pytest.raises(ValueError, match="evidenceMessageIds"):
        validate_pair(req, res)


def test_group_c_clarify_mixed_known_and_unknown_evidence_id_rejected():
    req = AnalyzeRequest(**_load_sample("clarify.request.json"))
    res_data = _load_sample("clarify.response.json")
    res_data["evidenceMessageIds"].append(UNKNOWN_UUID)
    res = AnalyzeResult(**res_data)

    with pytest.raises(ValueError, match="evidenceMessageIds"):
        validate_pair(req, res)


@pytest.mark.parametrize("validate_in_analyzer", [False, True], ids=["endpoint", "analyzer"])
def test_group_c_http_boundary_returns_500_invalid_ai_output_on_unknown_evidence(
    monkeypatch: pytest.MonkeyPatch,
    validate_in_analyzer: bool,
):
    payload = _load_sample("resolved.request.json")
    bad_result_data = _load_sample("resolved.response.json")
    bad_result_data["evidenceMessageIds"] = [UNKNOWN_UUID]
    bad_result = AnalyzeResult(**bad_result_data)

    def analyze_with_unknown_evidence(request: AnalyzeRequest) -> AnalyzeResult:
        if validate_in_analyzer:
            validate_pair(request, bad_result)
        return bad_result

    monkeypatch.setattr(ai_main, "analyze_conversation", analyze_with_unknown_evidence)

    status, body = _asgi_request("POST", "/internal/analyze", payload)
    assert status == 500
    assert body["detail"]["code"] == "INVALID_AI_OUTPUT"
    assert UNKNOWN_UUID in body["detail"]["message"]


# ============================================================================
# ĐỐI CHIẾU TOÀN BỘ BIÊN HTTP VỚI MẪU CHUẨN VÀ 17 CA VN_DATASET
# ============================================================================


def test_health_endpoint_ok():
    status, body = _asgi_request("GET", "/health")
    assert status == 200
    assert body == {"status": "ok", "service": "ai"}


@pytest.mark.parametrize("sample_name", ["resolved", "clarify", "no_action"])
def test_http_endpoint_passes_contract_on_fixed_samples(sample_name: str):
    payload = _load_sample(f"{sample_name}.request.json")
    expected = AnalyzeResult(**_load_sample(f"{sample_name}.response.json"))

    status, body = _asgi_request("POST", "/internal/analyze", payload)
    assert status == 200

    req = AnalyzeRequest(**payload)
    actual = AnalyzeResult(**body)
    validate_pair(req, actual)
    assert actual.outcome is expected.outcome


@pytest.mark.parametrize("case", VN_DATASET["cases"], ids=lambda c: c["id"])
def test_http_endpoint_passes_contract_on_all_17_vn_dataset_cases(case: dict):
    payload = case["request"]
    status, body = _asgi_request("POST", "/internal/analyze", payload)
    assert status == 200

    req = AnalyzeRequest(**payload)
    res = AnalyzeResult(**body)
    validate_pair(req, res)

    if res.outcome is Outcome.scheduled:
        assert res.reminder is not None
        assert res.question is None
        assert res.reminder.startsAt.utcoffset() is not None
        assert res.reminder.leadMinutes is None or res.reminder.leadMinutes >= 0
    elif res.outcome is Outcome.needs_clarification:
        assert res.question is not None
        assert res.reminder is None
        assert len(res.evidenceMessageIds) >= 1
    else:
        assert res.reminder is None
        assert res.question is None
        assert res.evidenceMessageIds == []
