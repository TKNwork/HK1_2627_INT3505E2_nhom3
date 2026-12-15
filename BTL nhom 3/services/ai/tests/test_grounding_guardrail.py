"""Guardrail chống bịa ngày/giờ: LLM trả `scheduled` nhưng hội thoại thiếu ngày hoặc giờ -> needs_clarification."""
import json
import uuid

import pytest

from llm_client import _parse_llm_payload
from context_builder import build_context
from schemas import AnalyzeRequest


def _run(texts, llm_output):
    ids = [str(uuid.uuid4()) for _ in texts]
    req = AnalyzeRequest(
        groupId=str(uuid.uuid4()), triggerMessageId=ids[-1], timezone="Asia/Ho_Chi_Minh",
        messages=[{"id": i, "seq": n + 1, "text": t} for n, (i, t) in enumerate(zip(ids, texts))],
    )
    ctx = build_context(req)
    return _parse_llm_payload(json.dumps(llm_output), req, ctx)


def _scheduled(starts="2026-12-17T20:00:00+07:00", lead=None):
    return {"outcome": "scheduled", "evidenceShortIds": ["M01"], "question": None,
            "reminder": {"title": "Họp nhóm", "startsAt": starts, "timezone": "Asia/Ho_Chi_Minh",
                         "leadMinutes": lead, "location": None}}


def test_missing_date_forces_clarification():
    r = _run(["Họp nhóm lúc 10h nhé", "ok chốt", "@ai tạo lịch giúp"], _scheduled())
    assert r.outcome.value == "needs_clarification" and r.reminder is None and "ngày nào" in r.question
    assert len(r.evidenceMessageIds) == 1


def test_missing_time_forces_clarification():
    r = _run(["tối mai họp nhóm nha", "ok", "@ai tạo lịch"], _scheduled())
    assert r.outcome.value == "needs_clarification" and "mấy giờ" in r.question


def test_vague_weekend_is_not_a_date():
    r = _run(["cuối tuần này họp nhóm 9h sáng đi", "ok chốt", "@ai tạo lịch"], _scheduled())
    assert r.outcome.value == "needs_clarification"


def test_lead_phrase_and_bot_call_do_not_count_as_time_or_date():
    r = _run(["mai họp nhóm nhé", "ok", "@ai tạo lịch lúc 8h, nhắc trước 15 phút"], _scheduled())
    assert r.outcome.value == "needs_clarification" and "mấy giờ" in r.question
    r = _run(["mai họp nhóm nhé", "ok chốt, nhắc trước 1h"], _scheduled())
    assert r.outcome.value == "needs_clarification"


@pytest.mark.parametrize("texts", [
    ["toi nay hop nhom luc 8h30 dc ko", "ok chot", "@ai tao lich"],
    ["t6 tuần sau họp 14h30 nha", "ok", "@ai tạo lịch"],
    ["ngày 5/1 họp 9 giờ nhé", "oki", "@ai tạo lịch"],
    ["mốt họp lúc 15:00", "ok", "@ai tạo lịch"],
    ["cn tuần này họp 10h30", "ok", "@ai tạo lịch"],
])
def test_grounded_scheduled_is_kept(texts):
    assert _run(texts, _scheduled()).outcome.value == "scheduled"


def test_non_scheduled_untouched():
    out = {"outcome": "no_action", "evidenceShortIds": [], "reminder": None, "question": None}
    assert _run(["haha", "@ai xem giúp"], out).outcome.value == "no_action"
