"""Test logic "diễn biến mới nhất thắng" cho hội thoại tiếng Việt (rule + chốt chặn hybrid + grounding).

Năm nhóm: (1) phủ định/rút lại sau khi đã chốt, (2) hủy/hoãn hẳn, (3) đổi giờ chưa ai xác nhận,
(4) thiếu/mơ hồ ngày giờ, (5) tách chuyện nhiễu khỏi lịch họp chính.
"""
from __future__ import annotations

import sys
from datetime import date, datetime, time
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4
from zoneinfo import ZoneInfo

import pytest

AI_DIR = Path(__file__).resolve().parents[1]
if str(AI_DIR) not in sys.path:
    sys.path.insert(0, str(AI_DIR))

import analyzer  # noqa: E402
from analyzer import _extract_time, analyze_conversation_rule  # noqa: E402
from context_builder import build_context  # noqa: E402
from llm_client import LLMClientError, _enforce_grounding  # noqa: E402
from schemas import AnalyzeRequest, AnalyzeResult, ConversationMessage, Outcome, validate_pair  # noqa: E402

TZ = "Asia/Ho_Chi_Minh"
REF_NOW = datetime(2026, 12, 7, 9, 30, tzinfo=ZoneInfo(TZ))  # Thứ 2, 07/12/2026


def _req(texts: list[str]) -> AnalyzeRequest:
    ids = [uuid4() for _ in texts]
    return AnalyzeRequest(
        groupId=uuid4(),
        triggerMessageId=ids[-1],
        timezone=TZ,
        messages=[ConversationMessage(id=i, seq=n + 1, text=t) for n, (i, t) in enumerate(zip(ids, texts))],
    )


def _rule(texts: list[str]) -> AnalyzeResult:
    req = _req(texts)
    result = analyze_conversation_rule(req)
    validate_pair(req, result)
    return result


def _llm_scheduled(req: AnalyzeRequest, starts_at: datetime) -> AnalyzeResult:
    """Kết quả "mô hình" sai: vẫn trả scheduled bám vào lời chốt cũ."""
    return AnalyzeResult(
        outcome=Outcome.scheduled,
        evidenceMessageIds=[req.messages[1].id],
        reminder={"title": "Họp nhóm", "startsAt": starts_at, "timezone": TZ},
        question=None,
    )


def _hybrid(monkeypatch, texts: list[str], starts_at: datetime) -> AnalyzeResult:
    monkeypatch.setenv("AI_ENGINE", "hybrid")
    req = _req(texts)
    with patch("analyzer.analyze_with_ollama", return_value=_llm_scheduled(req, starts_at)):
        result = analyzer.analyze_conversation(req)
    validate_pair(req, result)
    return result


DEC8_2000 = datetime(2026, 12, 8, 20, 0, tzinfo=ZoneInfo(TZ))

# ---------------------------------------------------------------- 1. Phủ định / rút lại
RETRACT_CASES = [
    ["Mai 8h tối họp nha", "Ok chốt", "Chưa chốt họp 8h ngày mai đâu @AI"],
    ["Mai 8h tối họp nha", "Ok chốt", "khoan đã chưa chốt", "@AI tạo lịch"],
    ["Mai 8h tối họp nha", "Ok chốt", "@AI đừng tạo lịch vội"],
    ["Mai 8h tối họp nha", "Ok chốt", "Chưa thống nhất mà", "@AI tạo lịch"],
    ["Mai 8h tối họp nha", "Ok chốt", "khoan đã", "@AI tạo lịch"],
    ["Mai 8h tối họp nha", "Ok chốt", "ko chốt đâu nhé", "@AI tạo lịch"],
    ["Họp 21/12/2026 lúc 20h nhé", "Ok chốt", "Chưa chốt nha", "@AI tạo lịch"],
]


@pytest.mark.parametrize("texts", RETRACT_CASES)
def test_group1_retraction_after_confirm_is_not_scheduled(texts):
    assert _rule(texts).outcome in (Outcome.no_action, Outcome.needs_clarification)


@pytest.mark.parametrize("texts", RETRACT_CASES)
def test_group1_hybrid_guard_overrides_llm_scheduled(monkeypatch, texts):
    result = _hybrid(monkeypatch, texts, DEC8_2000)
    assert result.outcome in (Outcome.no_action, Outcome.needs_clarification)
    assert result.reminder is None


def test_group1_reconfirm_after_retraction_still_schedules():
    result = _rule(["Họp 21/12/2026 lúc 20h nhé", "Ok chốt", "Chưa chốt nha", "Ok chốt 20h ngày 21/12/2026 nhé", "@AI tạo lịch"])
    assert result.outcome is Outcome.scheduled
    assert result.reminder.startsAt == datetime(2026, 12, 21, 20, 0, tzinfo=ZoneInfo(TZ))


# ---------------------------------------------------------------- 2. Hủy / hoãn hẳn
CANCEL_CASES = [
    "thôi mai nghỉ không họp nữa",
    "hủy kèo họp tối mai nha",
    "dẹp lịch họp tuần này đi",
    "Hoãn họp nhé",
]


@pytest.mark.parametrize("cancel", CANCEL_CASES)
def test_group2_cancel_is_no_action(cancel):
    result = _rule(["Họp 21/12/2026 lúc 20h nhé", "Ok chốt", cancel, "@AI tạo lịch"])
    assert result.outcome is Outcome.no_action
    assert result.reminder is None and result.question is None


@pytest.mark.parametrize("cancel", CANCEL_CASES)
def test_group2_hybrid_forces_no_action_even_if_llm_says_scheduled(monkeypatch, cancel):
    result = _hybrid(monkeypatch, ["Mai 8h tối họp nha", "Ok chốt", cancel, "@AI tạo lịch"], DEC8_2000)
    assert result.outcome is Outcome.no_action


def test_group2_cancel_inside_trigger_message():
    assert _rule(["Họp 21/12/2026 lúc 20h nhé", "Ok chốt", "@AI hủy kèo họp đi"]).outcome is Outcome.no_action


def test_group2_new_proposal_after_cancel_can_schedule_again():
    result = _rule([
        "Họp 21/12/2026 lúc 20h nhé", "Ok chốt", "hủy kèo họp nha",
        "Họp lại 22/12/2026 lúc 9h nhé", "Ok chốt", "@AI tạo lịch",
    ])
    assert result.outcome is Outcome.scheduled
    assert result.reminder.startsAt == datetime(2026, 12, 22, 9, 0, tzinfo=ZoneInfo(TZ))


def test_group2_offtopic_cancel_does_not_cancel_meeting():
    result = _rule(["Họp 21/12/2026 lúc 20h nhé", "Ok chốt 20h ngày 21/12/2026", "hủy kèo ăn tối nha", "@AI tạo lịch"])
    assert result.outcome is Outcome.scheduled


# ---------------------------------------------------------------- 3. Đổi giờ chưa xác nhận
SWITCH = ["Mai 8h tối họp", "ok chốt", "khoan 8h mình bận, dời sang 9h tối được không?", "@AI tạo lịch"]


def test_group3_unconfirmed_time_change_asks_which_time():
    result = _rule(SWITCH)
    assert result.outcome is Outcome.needs_clarification
    assert "20h" in result.question and "21h" in result.question
    assert result.reminder is None


def test_group3_hybrid_guard_downgrades_scheduled_old_or_new_time(monkeypatch):
    for starts in (DEC8_2000, datetime(2026, 12, 8, 21, 0, tzinfo=ZoneInfo(TZ))):
        result = _hybrid(monkeypatch, SWITCH, starts)
        assert result.outcome is Outcome.needs_clarification
        assert "20h" in result.question and "21h" in result.question


def test_group3_confirmed_new_time_schedules_new_time():
    result = _rule([
        "Họp 21/12/2026 lúc 20h nhé", "ok chốt", "khoan 20h mình bận, dời sang 21h được không?",
        "Ok chốt 21h ngày 21/12/2026 nhé", "@AI tạo lịch",
    ])
    assert result.outcome is Outcome.scheduled
    assert result.reminder.startsAt == datetime(2026, 12, 21, 21, 0, tzinfo=ZoneInfo(TZ))


def test_group3_khoan_da_with_new_time_is_change_not_plain_retract():
    result = _rule(["Mai 8h tối họp", "ok chốt", "khoan đã, 8h mình bận, dời sang 9h tối được không?", "@AI tạo lịch"])
    assert result.outcome is Outcome.needs_clarification


# ---------------------------------------------------------------- 4. Thiếu / mơ hồ -> không bịa
@pytest.mark.parametrize("vague", ["Tối mai họp nhé", "Cuối tuần họp nhé"])
def test_group4_vague_when_asks_instead_of_inventing(vague):
    result = _rule([vague, "Ok chốt", "@AI tạo lịch"])
    assert result.outcome is Outcome.needs_clarification
    assert result.reminder is None


def test_group4_missing_date_or_time_asks():
    assert _rule(["Họp lúc 9h nhé", "Ok chốt", "@AI tạo lịch"]).outcome is Outcome.needs_clarification
    assert _rule(["Họp ngày 21/12/2026 nhé", "Ok chốt", "@AI tạo lịch"]).outcome is Outcome.needs_clarification


def _ctx(texts):
    req = _req(texts)
    return req, build_context(req, reference_now=REF_NOW)


def _scheduled(req, starts_at):
    return AnalyzeResult(
        outcome=Outcome.scheduled, evidenceMessageIds=[req.messages[1].id],
        reminder={"title": "Họp nhóm", "startsAt": starts_at, "timezone": TZ}, question=None,
    )


def test_group4_grounding_rejects_invented_time_for_vague_evening():
    req, ctx = _ctx(["Tối mai họp nhé", "Ok chốt", "@AI tạo lịch"])
    with pytest.raises(LLMClientError):
        _enforce_grounding(_scheduled(req, DEC8_2000), ctx)  # "20:00" bịa: hội thoại không có giờ


def test_group4_grounding_rejects_invented_date_for_weekend():
    req, ctx = _ctx(["Cuối tuần 8h tối họp nhé", "Ok chốt", "@AI tạo lịch"])
    with pytest.raises(LLMClientError):
        _enforce_grounding(_scheduled(req, DEC8_2000), ctx)  # không có ngày cụ thể


def test_group4_grounding_accepts_grounded_relative_time_and_date():
    req, ctx = _ctx(["Tối mai 8h họp nhé", "Ok chốt", "@AI tạo lịch"])
    _enforce_grounding(_scheduled(req, DEC8_2000), ctx)  # không ném lỗi


def test_group4_grounding_rejects_wrong_date_and_wrong_time():
    req, ctx = _ctx(["Tối mai 8h họp nhé", "Ok chốt", "@AI tạo lịch"])
    with pytest.raises(LLMClientError):
        _enforce_grounding(_scheduled(req, datetime(2026, 12, 9, 20, 0, tzinfo=ZoneInfo(TZ))), ctx)
    with pytest.raises(LLMClientError):
        _enforce_grounding(_scheduled(req, datetime(2026, 12, 8, 15, 30, tzinfo=ZoneInfo(TZ))), ctx)


# ---------------------------------------------------------------- 5. Nhiễu vs lịch họp chính
def test_group5_noise_clause_in_same_message_uses_meeting_time():
    assert _extract_time("mai 7h30 mình thi, tối mai 8h họp nhóm nha") == time(20, 0)
    assert _extract_time("tối mai 8h họp nhóm nha, còn mai 7h30 mình thi") == time(20, 0)


def test_group5_rule_schedules_2000_not_0730():
    result = _rule(["Ngày 25/12/2026: 7h30 mình thi, tối 8h họp nhóm nha", "Ok chốt", "@AI tạo lịch"])
    assert result.outcome is Outcome.scheduled
    assert result.reminder.startsAt == datetime(2026, 12, 25, 20, 0, tzinfo=ZoneInfo(TZ))


def test_group5_noise_in_separate_message_does_not_cause_false_clarification():
    result = _rule(["25/12/2026 7h30 mình thi", "Tối 8h họp nhóm nha ngày 25/12/2026", "Ok chốt", "@AI tạo lịch"])
    assert result.outcome is Outcome.scheduled
    assert result.reminder.startsAt.time() == time(20, 0)


def test_group5_grounding_rejects_noise_time_0730():
    req, ctx = _ctx(["mai 7h30 mình thi, tối mai 8h họp nhóm nha", "Ok chốt", "@AI tạo lịch"])
    with pytest.raises(LLMClientError):
        _enforce_grounding(_scheduled(req, datetime(2026, 12, 8, 7, 30, tzinfo=ZoneInfo(TZ))), ctx)
    _enforce_grounding(_scheduled(req, DEC8_2000), ctx)


def test_extract_time_period_before_hour():
    assert _extract_time("Họp tối mai 8h nhé") == time(20, 0)
    assert _extract_time("Sáng mai 9h30") == time(9, 30)
    assert _extract_time("chiều 2h họp") == time(14, 0)
