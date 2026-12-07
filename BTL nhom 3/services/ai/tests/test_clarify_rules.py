"""Bộ test bảng quyết định cho Issue #62 ([T14-A03] Phân biệt hỏi lại và không cần tạo lịch)."""
from __future__ import annotations

import json
import sys
from datetime import datetime
from pathlib import Path
from uuid import UUID

import pytest

AI_DIR = Path(__file__).resolve().parents[1]
SAMPLES = AI_DIR / "samples"

sys.path.insert(0, str(AI_DIR))
from analyzer import analyze_conversation  # noqa: E402
from schemas import AnalyzeRequest, AnalyzeResult, Outcome, validate_pair  # noqa: E402


def _load_sample(name: str) -> dict:
    return json.loads((SAMPLES / name).read_text(encoding="utf-8"))


def test_r1_confirmed_without_location_and_lead_minutes_still_scheduled():
    """R1: Đủ ngày + giờ và đã chốt nhưng thiếu location và leadMinutes -> vẫn scheduled."""
    req = AnalyzeRequest(
        groupId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        triggerMessageId="c1000000-0000-4000-8000-000000000003",
        timezone="Asia/Ho_Chi_Minh",
        messages=[
            {"id": "c1000000-0000-4000-8000-000000000001", "seq": 1, "text": "Họp ngày 21/12/2026 lúc 9h30 nhé?"},
            {"id": "c1000000-0000-4000-8000-000000000002", "seq": 2, "text": "Chốt 9h30 ngày 21/12/2026 nha."},
            {"id": "c1000000-0000-4000-8000-000000000003", "seq": 3, "text": "@AI tạo lịch giúp nhóm."},
        ],
    )

    result = analyze_conversation(req)
    validate_pair(req, result)

    assert result.outcome is Outcome.scheduled
    assert result.question is None
    assert result.reminder is not None
    assert result.reminder.startsAt == datetime.fromisoformat("2026-12-21T09:30:00+07:00")
    assert result.reminder.location is None
    assert result.reminder.leadMinutes is None
    assert result.evidenceMessageIds == [UUID("c1000000-0000-4000-8000-000000000002")]


def test_r2_reconfirmation_after_objection_schedules_latest_time():
    """R2 (AI-13): Có lời chốt cũ -> bị phản đối -> xác nhận mới chốt lại -> scheduled theo mốc mới."""
    req = AnalyzeRequest(
        groupId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        triggerMessageId="c2000000-0000-4000-8000-000000000005",
        timezone="Asia/Ho_Chi_Minh",
        messages=[
            {"id": "c2000000-0000-4000-8000-000000000001", "seq": 1, "text": "Họp nhóm ngày 16/12/2026 lúc 9h nhé."},
            {"id": "c2000000-0000-4000-8000-000000000002", "seq": 2, "text": "Chốt 9h ngày 16/12/2026 nha."},
            {"id": "c2000000-0000-4000-8000-000000000003", "seq": 3, "text": "Khoan, 9h mình bận thi, dời sang 14h30 được không?"},
            {"id": "c2000000-0000-4000-8000-000000000004", "seq": 4, "text": "Vậy thống nhất chốt lại 14h30 ngày 16/12/2026 nhé."},
            {"id": "c2000000-0000-4000-8000-000000000005", "seq": 5, "text": "@AI tạo lịch họp giúp nhóm."},
        ],
    )

    result = analyze_conversation(req)
    validate_pair(req, result)

    assert result.outcome is Outcome.scheduled
    assert result.reminder is not None
    assert result.reminder.startsAt == datetime.fromisoformat("2026-12-16T14:30:00+07:00")
    assert result.evidenceMessageIds == [UUID("c2000000-0000-4000-8000-000000000004")]


def test_r3_objection_after_confirmation_with_counter_time_needs_clarification():
    """R3 (AI-10): Phản đối kèm đề xuất giờ mới sau lời chốt và chưa chốt lại -> needs_clarification."""
    req = AnalyzeRequest(
        groupId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        triggerMessageId="c3000000-0000-4000-8000-000000000004",
        timezone="Asia/Ho_Chi_Minh",
        messages=[
            {"id": "c3000000-0000-4000-8000-000000000001", "seq": 1, "text": "Ngày 14/12/2026 nhóm họp lúc 9h nhé."},
            {"id": "c3000000-0000-4000-8000-000000000002", "seq": 2, "text": "Chốt 9h ngày 14/12/2026 nha."},
            {"id": "c3000000-0000-4000-8000-000000000003", "seq": 3, "text": "Khoan, 9h mình kẹt lịch học, chuyển sang 15h được không?"},
            {"id": "c3000000-0000-4000-8000-000000000004", "seq": 4, "text": "@AI chốt lịch họp giúp nhóm."},
        ],
    )

    result = analyze_conversation(req)
    validate_pair(req, result)

    assert result.outcome is Outcome.needs_clarification
    assert result.reminder is None
    assert result.question == "Nhóm chọn họp lúc 9h hay 15h ngày 14/12?"
    assert result.evidenceMessageIds == [
        UUID("c3000000-0000-4000-8000-000000000002"),
        UUID("c3000000-0000-4000-8000-000000000003"),
    ]


def test_r3_objection_after_confirmation_without_counter_time_needs_clarification():
    """R3 (biến thể): Phản đối mốc đã chốt nhưng không nêu giờ thay thế -> vẫn needs_clarification."""
    req = AnalyzeRequest(
        groupId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        triggerMessageId="c3100000-0000-4000-8000-000000000003",
        timezone="Asia/Ho_Chi_Minh",
        messages=[
            {"id": "c3100000-0000-4000-8000-000000000001", "seq": 1, "text": "Chốt họp 9h ngày 14/12/2026 nha."},
            {"id": "c3100000-0000-4000-8000-000000000002", "seq": 2, "text": "Khoan, giờ đó mình bận rồi, không họp được."},
            {"id": "c3100000-0000-4000-8000-000000000003", "seq": 3, "text": "@AI tạo lịch họp giúp nhóm."},
        ],
    )

    result = analyze_conversation(req)
    validate_pair(req, result)

    assert result.outcome is Outcome.needs_clarification
    assert result.reminder is None
    assert result.question is not None and "9h" in result.question and "14/12" in result.question
    assert result.evidenceMessageIds == [
        UUID("c3100000-0000-4000-8000-000000000001"),
        UUID("c3100000-0000-4000-8000-000000000002"),
    ]


def test_r4_competing_proposals_without_confirmation_needs_clarification():
    """R4 (AI-02/AI-08/AI-09): Hai đề xuất cạnh tranh chưa chốt -> needs_clarification."""
    req = AnalyzeRequest(
        groupId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        triggerMessageId="c4000000-0000-4000-8000-000000000003",
        timezone="Asia/Ho_Chi_Minh",
        messages=[
            {"id": "c4000000-0000-4000-8000-000000000001", "seq": 1, "text": "Họp ngày 22/12/2026 lúc 8h30 nhé?"},
            {"id": "c4000000-0000-4000-8000-000000000002", "seq": 2, "text": "Mình chỉ họp được lúc 10h."},
            {"id": "c4000000-0000-4000-8000-000000000003", "seq": 3, "text": "@AI nhóm họp lúc nào?"},
        ],
    )

    result = analyze_conversation(req)
    validate_pair(req, result)

    assert result.outcome is Outcome.needs_clarification
    assert result.reminder is None
    assert result.question == "Nhóm chọn họp lúc 8h30 hay 10h ngày 22/12?"
    assert result.evidenceMessageIds == [
        UUID("c4000000-0000-4000-8000-000000000001"),
        UUID("c4000000-0000-4000-8000-000000000002"),
    ]


def test_r5_confirmed_missing_date_needs_clarification():
    """R5 (AI-16): Yêu cầu chốt có giờ nhưng thiếu ngày -> needs_clarification hỏi bổ sung ngày."""
    req = AnalyzeRequest(
        groupId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        triggerMessageId="c5000000-0000-4000-8000-000000000003",
        timezone="Asia/Ho_Chi_Minh",
        messages=[
            {"id": "c5000000-0000-4000-8000-000000000001", "seq": 1, "text": "Nhóm họp lúc 10h nhé."},
            {"id": "c5000000-0000-4000-8000-000000000002", "seq": 2, "text": "Chốt họp lúc 10h luôn."},
            {"id": "c5000000-0000-4000-8000-000000000003", "seq": 3, "text": "@AI tạo lịch họp giúp nhóm."},
        ],
    )

    result = analyze_conversation(req)
    validate_pair(req, result)

    assert result.outcome is Outcome.needs_clarification
    assert result.reminder is None
    assert result.question == "Nhóm định họp lúc 10h vào ngày nào?"
    assert result.evidenceMessageIds == [UUID("c5000000-0000-4000-8000-000000000002")]


def test_r6_confirmed_missing_time_with_and_without_location_needs_clarification():
    """R6 (AI-17): Yêu cầu chốt có ngày nhưng thiếu giờ -> needs_clarification hỏi bổ sung giờ."""
    req_with_loc = AnalyzeRequest(
        groupId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        triggerMessageId="c6000000-0000-4000-8000-000000000003",
        timezone="Asia/Ho_Chi_Minh",
        messages=[
            {"id": "c6000000-0000-4000-8000-000000000001", "seq": 1, "text": "Họp nhóm ngày 19/12/2026 tại Phòng B nhé."},
            {"id": "c6000000-0000-4000-8000-000000000002", "seq": 2, "text": "Chốt ngày 19/12/2026 tại Phòng B luôn."},
            {"id": "c6000000-0000-4000-8000-000000000003", "seq": 3, "text": "@AI tạo lịch họp giúp nhóm."},
        ],
    )

    res_with_loc = analyze_conversation(req_with_loc)
    validate_pair(req_with_loc, res_with_loc)

    assert res_with_loc.outcome is Outcome.needs_clarification
    assert res_with_loc.reminder is None
    assert res_with_loc.question == "Nhóm định họp ngày 19/12 tại Phòng B lúc mấy giờ?"
    assert res_with_loc.evidenceMessageIds == [UUID("c6000000-0000-4000-8000-000000000002")]

    req_no_loc = AnalyzeRequest(
        groupId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        triggerMessageId="c6100000-0000-4000-8000-000000000003",
        timezone="Asia/Ho_Chi_Minh",
        messages=[
            {"id": "c6100000-0000-4000-8000-000000000001", "seq": 1, "text": "Nhóm họp ngày 23/12/2026 nhé."},
            {"id": "c6100000-0000-4000-8000-000000000002", "seq": 2, "text": "Nhất trí luôn."},
            {"id": "c6100000-0000-4000-8000-000000000003", "seq": 3, "text": "@AI đặt lịch giúp nhóm."},
        ],
    )

    res_no_loc = analyze_conversation(req_no_loc)
    validate_pair(req_no_loc, res_no_loc)

    assert res_no_loc.outcome is Outcome.needs_clarification
    assert res_no_loc.reminder is None
    assert res_no_loc.question == "Nhóm định họp ngày 23/12 lúc mấy giờ?"
    assert res_no_loc.evidenceMessageIds == [
        UUID("c6100000-0000-4000-8000-000000000001"),
        UUID("c6100000-0000-4000-8000-000000000002"),
    ]


def test_r7_explicit_negated_confirmation_returns_no_action():
    """R7 (AI-11): Phủ định chốt tường minh (kể cả sau lời chốt trước) -> no_action."""
    req = AnalyzeRequest(
        groupId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        triggerMessageId="c7000000-0000-4000-8000-000000000004",
        timezone="Asia/Ho_Chi_Minh",
        messages=[
            {"id": "c7000000-0000-4000-8000-000000000001", "seq": 1, "text": "Họp ngày 15/12/2026 lúc 10h nhé?"},
            {"id": "c7000000-0000-4000-8000-000000000002", "seq": 2, "text": "Chốt 10h ngày 15/12/2026 nha."},
            {"id": "c7000000-0000-4000-8000-000000000003", "seq": 3, "text": "Chưa chốt 10h ngày 15/12/2026 đâu, để tối bàn tiếp."},
            {"id": "c7000000-0000-4000-8000-000000000004", "seq": 4, "text": "@AI kiểm tra lịch giúp nhóm."},
        ],
    )

    result = analyze_conversation(req)
    validate_pair(req, result)

    assert result.outcome is Outcome.no_action
    assert result.reminder is None
    assert result.question is None
    assert result.evidenceMessageIds == []


def test_r8_off_topic_and_handover_no_action_sample_match_contract():
    """R8 (AI-12): Hội thoại ngoài chủ đề & cặp mẫu bàn giao no_action khớp hợp đồng."""
    req = AnalyzeRequest(**_load_sample("no_action.request.json"))
    expected = AnalyzeResult(**_load_sample("no_action.response.json"))

    actual = analyze_conversation(req)
    validate_pair(req, actual)

    assert actual == expected
    assert actual.outcome is Outcome.no_action
    assert actual.reminder is None
    assert actual.question is None
    assert actual.evidenceMessageIds == []

@pytest.mark.parametrize(
    ("dialogue", "outcome", "question_parts"),
    [
        (["Chốt họp 10h ngày 08/12/2026.", "Mình không đồng ý giờ đó, đổi sang 15h được không?", "@AI xem lịch"],
         Outcome.needs_clarification, ["10h", "15h"]),
        (["Chốt họp 10h ngày 08/12/2026.", "Mình không bận, tham gia được.", "@AI xem lịch"],
         Outcome.scheduled, []),
        (["Chốt họp 10h ngày 08/12/2026.", "Mình sẽ gửi slide lúc 9h.", "@AI xem lịch"],
         Outcome.scheduled, []),
        (["Họp 10h nhé.", "@AI đặt lịch họp lúc 10h giúp nhóm."], Outcome.needs_clarification, ["10h", "ngày nào"]),
        (["@AI đặt lịch họp ngày 08/12/2026."], Outcome.needs_clarification, ["08/12", "mấy giờ"]),
        (["Chốt họp 10h ngày 08/12/2026.", "Chốt 15h được không?", "@AI tạo lịch."],
         Outcome.needs_clarification, ["10h", "15h"]),
        (["Họp 10h ngày 08/12/2026 nhé?", "Chốt 10h được không?", "@AI xem lịch."],
         Outcome.no_action, []),
        (["Chốt họp 10h ngày 08/12/2026.", "Mình bận gửi slide lúc 9h, 10h họp được.", "@AI tạo lịch."],
         Outcome.scheduled, []),
        (["Chốt họp 10h ngày 08/12/2026.", "10h mình bận gửi slide.", "@AI tạo lịch."],
         Outcome.needs_clarification, ["10h"]),
    ],
)
def test_objections_and_direct_requests(dialogue, outcome, question_parts):
    messages = [{"id": UUID(int=i), "seq": i, "text": text} for i, text in enumerate(dialogue, 1)]
    request = AnalyzeRequest(groupId=UUID(int=100), timezone="Asia/Ho_Chi_Minh",
                             triggerMessageId=messages[-1]["id"], messages=messages)
    result = analyze_conversation(request)
    validate_pair(request, result)
    assert result.outcome == outcome
    if outcome == Outcome.scheduled:
        assert result.reminder.startsAt.hour == 10
    else:
        assert result.reminder is None
        if question_parts:
            assert all(part in result.question for part in question_parts)
        else:
            assert result.question is None
