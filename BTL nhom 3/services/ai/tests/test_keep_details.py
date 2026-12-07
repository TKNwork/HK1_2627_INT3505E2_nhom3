"""Bộ test hồi quy nghiệp vụ cho Issue #61 ([T14-A02] Giữ đúng chi tiết lịch khi hội thoại đổi giờ)."""
from __future__ import annotations

import json
import sys
from datetime import datetime
from pathlib import Path
from uuid import UUID

import pytest

AI_DIR = Path(__file__).resolve().parents[1]
DATASET_PATH = AI_DIR / "samples" / "vn_dataset.json"

sys.path.insert(0, str(AI_DIR))
from analyzer import analyze_conversation  # noqa: E402
from schemas import AnalyzeRequest, AnalyzeResult, Outcome, validate_pair  # noqa: E402

_A03_PENDING_IDS = {"AI-10", "AI-16", "AI-17"}


def _load_cases() -> list[dict]:
    return json.loads(DATASET_PATH.read_text(encoding="utf-8"))["cases"]


def _load_a02_cases() -> list[dict]:
    return [c for c in _load_cases() if c["id"] not in _A03_PENDING_IDS]


@pytest.mark.parametrize("case", _load_a02_cases(), ids=lambda c: c["id"])
def test_vn_dataset_a02_scope_cases_match_expected(case: dict):
    """Toàn bộ 14 ca thuộc phạm vi hiện tại (trừ 3 ca chờ #62) phải khớp 100% expected."""
    req = AnalyzeRequest(**case["request"])
    expected = AnalyzeResult(**case["expected"])

    actual = analyze_conversation(req)
    validate_pair(req, actual)

    assert actual == expected


def test_a03_pending_cases_keep_existing_behavior():
    """Giữ nguyên hành vi 3 ca chờ quyết định nghiệp vụ ở #62 (AI-10, AI-16, AI-17)."""
    cases_by_id = {c["id"]: c for c in _load_cases()}

    res_10 = analyze_conversation(AnalyzeRequest(**cases_by_id["AI-10"]["request"]))
    assert res_10.outcome is Outcome.scheduled

    res_16 = analyze_conversation(AnalyzeRequest(**cases_by_id["AI-16"]["request"]))
    assert res_16.outcome is Outcome.no_action

    res_17 = analyze_conversation(AnalyzeRequest(**cases_by_id["AI-17"]["request"]))
    assert res_17.outcome is Outcome.no_action


def test_reschedule_keeps_date_location_and_lead_minutes():
    """Đổi giờ (8h30 tại Phòng A -> 10h -> chốt) giữ đúng ngày, Phòng A và leadMinutes=15."""
    req = AnalyzeRequest(
        groupId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        triggerMessageId="a1000000-0000-4000-8000-000000000004",
        timezone="Asia/Ho_Chi_Minh",
        messages=[
            {
                "id": "a1000000-0000-4000-8000-000000000001",
                "seq": 1,
                "text": "Họp dự án ngày 08/12/2026 lúc 8h30 tại Phòng A, nhắc trước 15 phút nhé?",
            },
            {
                "id": "a1000000-0000-4000-8000-000000000002",
                "seq": 2,
                "text": "8h30 hơi sớm, đổi sang 10h được không?",
            },
            {
                "id": "a1000000-0000-4000-8000-000000000003",
                "seq": 3,
                "text": "Chốt 10h nhé.",
            },
            {
                "id": "a1000000-0000-4000-8000-000000000004",
                "seq": 4,
                "text": "@AI tạo lịch giúp nhóm.",
            },
        ],
    )

    result = analyze_conversation(req)
    validate_pair(req, result)

    assert result.outcome is Outcome.scheduled
    assert result.reminder is not None
    assert result.reminder.startsAt == datetime.fromisoformat("2026-12-08T10:00:00+07:00")
    assert result.reminder.timezone == "Asia/Ho_Chi_Minh"
    assert result.reminder.location == "Phòng A"
    assert result.reminder.leadMinutes == 15
    assert result.evidenceMessageIds == [req.messages[0].id, req.messages[2].id]


def test_reschedule_without_lead_minutes_returns_null():
    """Cùng hội thoại đổi giờ nhưng bỏ cấu hình nhắc -> leadMinutes phải là None."""
    req = AnalyzeRequest(
        groupId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        triggerMessageId="a2000000-0000-4000-8000-000000000004",
        timezone="Asia/Ho_Chi_Minh",
        messages=[
            {
                "id": "a2000000-0000-4000-8000-000000000001",
                "seq": 1,
                "text": "Họp dự án ngày 08/12/2026 lúc 8h30 tại Phòng A nhé?",
            },
            {
                "id": "a2000000-0000-4000-8000-000000000002",
                "seq": 2,
                "text": "Đổi sang 10h được không?",
            },
            {
                "id": "a2000000-0000-4000-8000-000000000003",
                "seq": 3,
                "text": "Chốt 10h nhé.",
            },
            {
                "id": "a2000000-0000-4000-8000-000000000004",
                "seq": 4,
                "text": "@AI tạo lịch giúp nhóm.",
            },
        ],
    )

    result = analyze_conversation(req)
    validate_pair(req, result)

    assert result.outcome is Outcome.scheduled
    assert result.reminder is not None
    assert result.reminder.startsAt == datetime.fromisoformat("2026-12-08T10:00:00+07:00")
    assert result.reminder.location == "Phòng A"
    assert result.reminder.leadMinutes is None


def test_off_topic_message_with_other_time_does_not_skew_short_confirmation():
    """Tin ngoài lề có giờ/ngày/địa điểm khác không làm lệch kết luận khi chốt ngắn gọn."""
    req = AnalyzeRequest(
        groupId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        triggerMessageId="a3000000-0000-4000-8000-000000000005",
        timezone="Asia/Ho_Chi_Minh",
        messages=[
            {
                "id": "a3000000-0000-4000-8000-000000000001",
                "seq": 1,
                "text": "Họp ngày 14/12/2026 lúc 8h30 tại Phòng A nhé.",
            },
            {
                "id": "a3000000-0000-4000-8000-000000000002",
                "seq": 2,
                "text": "Đổi sang 10h được không?",
            },
            {
                "id": "a3000000-0000-4000-8000-000000000003",
                "seq": 3,
                "text": "Ngoài lề xíu, tối 15/12 lúc 19h30 đi ăn tại Quán B không mọi người?",
            },
            {
                "id": "a3000000-0000-4000-8000-000000000004",
                "seq": 4,
                "text": "Quay lại việc họp, nhất trí nhé.",
            },
            {
                "id": "a3000000-0000-4000-8000-000000000005",
                "seq": 5,
                "text": "@AI tạo lịch họp giúp nhóm.",
            },
        ],
    )

    result = analyze_conversation(req)
    validate_pair(req, result)

    assert result.outcome is Outcome.scheduled
    assert result.reminder is not None
    assert result.reminder.startsAt == datetime.fromisoformat("2026-12-14T10:00:00+07:00")
    assert result.reminder.location == "Phòng A"
    assert result.evidenceMessageIds == [
        UUID("a3000000-0000-4000-8000-000000000001"),
        UUID("a3000000-0000-4000-8000-000000000002"),
        UUID("a3000000-0000-4000-8000-000000000004"),
    ]


def test_ai04_lead_duration_in_hours_not_misread_as_meeting_time():
    """AI-04: 'nhắc trước 1 giờ' không bị bắt nhầm thành 01:00; kế thừa đúng giờ và evidence."""
    req = AnalyzeRequest(
        groupId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        triggerMessageId="a4000000-0000-4000-8000-000000000004",
        timezone="Asia/Ho_Chi_Minh",
        messages=[
            {"id": "a4000000-0000-4000-8000-000000000001", "seq": 1, "text": "Họp ngày 06/12/2026 lúc 9h nhé?"},
            {"id": "a4000000-0000-4000-8000-000000000002", "seq": 2, "text": "Lùi sang 10h30 cho đỡ cập rập đi."},
            {"id": "a4000000-0000-4000-8000-000000000003", "seq": 3, "text": "Nhất trí, nhắc trước 1 giờ nhé."},
            {"id": "a4000000-0000-4000-8000-000000000004", "seq": 4, "text": "@AI đặt lịch giúp nhóm."},
        ],
    )

    result = analyze_conversation(req)
    validate_pair(req, result)

    assert result.outcome is Outcome.scheduled
    assert result.reminder is not None
    assert result.reminder.startsAt == datetime.fromisoformat("2026-12-06T10:30:00+07:00")
    assert result.reminder.leadMinutes == 60
    assert result.evidenceMessageIds == [
        UUID("a4000000-0000-4000-8000-000000000001"),
        UUID("a4000000-0000-4000-8000-000000000002"),
        UUID("a4000000-0000-4000-8000-000000000003"),
    ]


def test_ai06_focus_message_id_isolates_schedule_and_allows_trigger_lead_minutes():
    """AI-06: focusMessageId chọn đúng lịch 1, không dính leadMinutes của lịch 2, vẫn nhận leadMinutes ở @ai."""
    req = AnalyzeRequest(
        groupId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        triggerMessageId="a6000000-0000-4000-8000-000000000005",
        focusMessageId="a6000000-0000-4000-8000-000000000002",
        timezone="Asia/Ho_Chi_Minh",
        messages=[
            {"id": "a6000000-0000-4000-8000-000000000001", "seq": 1, "text": "Họp review slide ngày 09/12/2026 lúc 9h nhé."},
            {"id": "a6000000-0000-4000-8000-000000000002", "seq": 2, "text": "Chốt 9h ngày 09/12/2026 nhé."},
            {"id": "a6000000-0000-4000-8000-000000000003", "seq": 3, "text": "Tiện thể tối 10/12/2026 lúc 18h đi ăn liên hoan nhé."},
            {"id": "a6000000-0000-4000-8000-000000000004", "seq": 4, "text": "Chốt 18h ngày 10/12/2026, nhắc trước 45 phút."},
            {"id": "a6000000-0000-4000-8000-000000000005", "seq": 5, "text": "@ai tạo lịch tin họp slide này, nhắc trước 15 phút."},
        ],
    )

    result = analyze_conversation(req)
    validate_pair(req, result)

    assert result.outcome is Outcome.scheduled
    assert result.reminder is not None
    assert result.reminder.startsAt == datetime.fromisoformat("2026-12-09T09:00:00+07:00")
    assert result.reminder.leadMinutes == 15
    assert result.evidenceMessageIds == [req.messages[1].id, req.messages[4].id]


def test_ai07_natural_confirmation_does_not_false_positive_on_negation_followup_or_banter():
    """AI-07: đồng thuận tự nhiên hoạt động nhưng không bắt nhầm tán gẫu hay câu tiếp lời sau phủ định."""
    req_after_negation = AnalyzeRequest(
        groupId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        triggerMessageId="a7000000-0000-4000-8000-000000000004",
        timezone="Asia/Ho_Chi_Minh",
        messages=[
            {"id": "a7000000-0000-4000-8000-000000000001", "seq": 1, "text": "Họp ngày 15/12/2026 lúc 10h nhé?"},
            {"id": "a7000000-0000-4000-8000-000000000002", "seq": 2, "text": "Chưa chốt 10h ngày 15/12/2026 đâu, để tối bàn tiếp."},
            {"id": "a7000000-0000-4000-8000-000000000003", "seq": 3, "text": "Ok để tối bàn tiếp nhé."},
            {"id": "a7000000-0000-4000-8000-000000000004", "seq": 4, "text": "@AI kiểm tra lịch giúp nhóm."},
        ],
    )
    res_neg = analyze_conversation(req_after_negation)
    validate_pair(req_after_negation, res_neg)
    assert res_neg.outcome is Outcome.no_action

    req_banter = AnalyzeRequest(
        groupId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        triggerMessageId="a7100000-0000-4000-8000-000000000003",
        timezone="Asia/Ho_Chi_Minh",
        messages=[
            {"id": "a7100000-0000-4000-8000-000000000001", "seq": 1, "text": "Mình vừa đẩy slide lên Drive rồi."},
            {"id": "a7100000-0000-4000-8000-000000000002", "seq": 2, "text": "Ok cảm ơn cậu nha."},
            {"id": "a7100000-0000-4000-8000-000000000003", "seq": 3, "text": "@AI xem giúp nhóm có lịch nào chưa."},
        ],
    )
    res_banter = analyze_conversation(req_banter)
    validate_pair(req_banter, res_banter)
    assert res_banter.outcome is Outcome.no_action


def test_ai15_location_strips_trailing_particles():
    """AI-15: regex location không cắt dính từ cảm thán cuối câu ('Phòng A nhé' -> 'Phòng A')."""
    req = AnalyzeRequest(
        groupId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        triggerMessageId="a8000000-0000-4000-8000-000000000003",
        timezone="Asia/Ho_Chi_Minh",
        messages=[
            {"id": "a8000000-0000-4000-8000-000000000001", "seq": 1, "text": "Họp nhóm ngày 14/12/2026 tại Phòng A nhé mọi người."},
            {"id": "a8000000-0000-4000-8000-000000000002", "seq": 2, "text": "Chốt 10h nha."},
            {"id": "a8000000-0000-4000-8000-000000000003", "seq": 3, "text": "@AI tạo lịch họp giúp nhóm."},
        ],
    )

    result = analyze_conversation(req)
    validate_pair(req, result)

    assert result.outcome is Outcome.scheduled
    assert result.reminder is not None
    assert result.reminder.location == "Phòng A"


def test_starts_at_offset_matches_request_timezone():
    """startsAt có offset và timezone khớp đúng với request.timezone."""
    req = AnalyzeRequest(
        groupId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        triggerMessageId="a9000000-0000-4000-8000-000000000003",
        timezone="Asia/Tokyo",
        messages=[
            {"id": "a9000000-0000-4000-8000-000000000001", "seq": 1, "text": "Họp ngày 20/12/2026 lúc 9h tại Phòng C nhé."},
            {"id": "a9000000-0000-4000-8000-000000000002", "seq": 2, "text": "Chốt 9h ngày 20/12/2026."},
            {"id": "a9000000-0000-4000-8000-000000000003", "seq": 3, "text": "@AI tạo lịch giúp."},
        ],
    )

    result = analyze_conversation(req)
    validate_pair(req, result)

    assert result.outcome is Outcome.scheduled
    assert result.reminder is not None
    assert result.reminder.timezone == "Asia/Tokyo"
    assert result.reminder.startsAt == datetime.fromisoformat("2026-12-20T09:00:00+09:00")
    assert result.reminder.startsAt.utcoffset().total_seconds() == 9 * 3600

@pytest.mark.parametrize(
    ("dialogue", "expected_hour"),
    [
        (["Họp 10h ngày 08/12/2026 nhé?", "Mình gửi slide rồi.", "Ok, cảm ơn cậu."], None),
        (["Họp 10h ngày 08/12/2026 nhé?", "Ok."], 10),
        (["Chốt họp 10h ngày 08/12/2026.", "Ngoài lề, chốt đi ăn 19h30 nhé."], 10),
    ],
)
def test_confirmation_belongs_to_schedule(dialogue, expected_hour):
    messages = [
        {"id": UUID(int=i), "seq": i, "text": text}
        for i, text in enumerate([*dialogue, "@AI xem lịch"], start=1)
    ]
    request = AnalyzeRequest(groupId=UUID(int=100), triggerMessageId=messages[-1]["id"],
                             timezone="Asia/Ho_Chi_Minh", messages=messages)
    result = analyze_conversation(request)
    if expected_hour is None:
        assert result.outcome == Outcome.no_action
        assert result.reminder is None
    else:
        assert result.outcome == Outcome.scheduled
        assert result.reminder.startsAt.hour == expected_hour
