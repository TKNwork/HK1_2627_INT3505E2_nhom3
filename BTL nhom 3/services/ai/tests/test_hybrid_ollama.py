"""Kiểm thử Pha 2 - Bước 2.1: context_builder, llm_client, cơ chế Hybrid & fallback Ollama."""
from __future__ import annotations

import json
import sys
import urllib.error
import urllib.request
from datetime import date, datetime, time
from pathlib import Path
from unittest.mock import patch
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import pytest

AI_DIR = Path(__file__).resolve().parents[1]
if str(AI_DIR) not in sys.path:
    sys.path.insert(0, str(AI_DIR))

import analyzer  # noqa: E402
from context_builder import (  # noqa: E402
    build_context,
    normalize_teencode,
    parse_vietnamese_date,
    parse_vietnamese_time,
    resolve_short_ids,
)
from llm_client import (  # noqa: E402
    LLMClientError,
    OllamaConfig,
    analyze_with_ollama,
)
from schemas import (  # noqa: E402
    AnalyzeRequest,
    AnalyzeResult,
    ConversationMessage,
    Outcome,
    validate_pair,
)

TZ = "Asia/Ho_Chi_Minh"
REF_NOW = datetime(2026, 12, 7, 9, 30, tzinfo=ZoneInfo(TZ))  # Thứ 2, 07/12/2026


def _make_request(
    texts: list[str],
    *,
    focus_index: int | None = None,
    trigger_index: int | None = None,
) -> tuple[AnalyzeRequest, list[UUID]]:
    ids = [uuid4() for _ in texts]
    messages = [
        ConversationMessage(id=uid, seq=idx + 1, text=text)
        for idx, (uid, text) in enumerate(zip(ids, texts))
    ]
    trig_idx = len(ids) - 1 if trigger_index is None else trigger_index
    req = AnalyzeRequest(
        groupId=uuid4(),
        triggerMessageId=ids[trig_idx],
        focusMessageId=ids[focus_index] if focus_index is not None else None,
        timezone=TZ,
        messages=messages,
    )
    return req, ids


def _ollama_has_model(model: str) -> bool:
    config = OllamaConfig.from_env()
    base_url = config.base_url.rstrip("/").removesuffix("/v1")
    if config.model != model:
        return False
    try:
        with urllib.request.urlopen(f"{base_url.rstrip('/')}/api/tags", timeout=2.0) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
        models = [m.get("name", "") for m in payload.get("models", [])]
        return any(name == model or name.startswith(f"{model}:") for name in models)
    except Exception:  # noqa: BLE001
        return False


# ---------------------------------------------------------------------------
# 1. Unit tests cho context_builder.py
# ---------------------------------------------------------------------------


def test_context_builder_filters_noise_but_keeps_short_decisions():
    req, ids = _make_request(
        [
            "haha",
            "Trưa nay đi uống trà sữa không mọi người?",
            "Tối mai 8h họp nhóm qua gg meet nhé mn",
            "ok",
            "chốt",
            "khoan",
            "không được",
            "@ai tạo lịch giúp nhóm",
        ]
    )
    ctx = build_context(req, reference_now=REF_NOW)

    # Tin tán gẫu ("haha") và rủ uống trà sữa bị lọc.
    assert ids[0] in ctx.dropped_message_ids
    assert ids[1] in ctx.dropped_message_ids

    # Các tin chốt/đồng thuận/phản đối ngắn và tin lịch họp/trigger đều được giữ.
    kept_uuids = set(ctx.uuid_to_short_id.keys())
    for idx in (2, 3, 4, 5, 6, 7):
        assert ids[idx] in kept_uuids


def test_context_builder_merges_consecutive_detail_and_preserves_short_ids():
    req, ids = _make_request(
        [
            "Tối mai 8h họp nhóm review tiến độ",
            "Qua Google Meet nhé, nhắc trước 15 phút",
            "Chốt luôn nhé",
            "@ai lên lịch",
        ]
    )
    ctx = build_context(req, reference_now=REF_NOW)

    # Tin 1 + 2 cùng ngữ cảnh (bổ sung địa điểm & nhắc trước) được gộp vào 1 turn, giữ đủ 2 Short-ID.
    assert ctx.turns[0].short_ids == ("M01", "M02")
    assert ctx.turns[0].uuids == (ids[0], ids[1])
    # Tin 3 ("Chốt luôn nhé") là lượt chốt riêng, không bị gộp vào tin đề xuất.
    assert ctx.turns[1].short_ids == ("M03",)
    assert ctx.short_id_to_uuid["M01"] == ids[0]
    assert ctx.short_id_to_uuid["M02"] == ids[1]
    assert ctx.short_id_to_uuid["M03"] == ids[2]


def test_context_builder_respects_focus_message_id():
    req, ids = _make_request(
        [
            "Họp lúc 9h ngày 10/12/2026",
            "Chốt 9h ngày 10/12/2026 nhé",
            "Khoan đổi sang 14h được không?",
            "@ai kiểm tra lịch",
        ],
        focus_index=1,
        trigger_index=1,
    )
    ctx = build_context(req, reference_now=REF_NOW)

    assert set(ctx.uuid_to_short_id.keys()) == {ids[0], ids[1]}
    assert "(focus, trigger)" in ctx.prompt_text


def test_vietnamese_teencode_and_relative_datetime_parsing():
    assert normalize_teencode("mn ơi t6 tuần sau họp qua gg meet đc ko, nhắc trc 15ph") == (
        "mọi người ơi thứ 6 tuần sau họp qua Google Meet được không, nhắc trước 15 phút"
    )

    # REF_NOW = Thứ 2, 07/12/2026
    assert parse_vietnamese_date("Tối mai họp nhé", REF_NOW) == date(2026, 12, 8)
    assert parse_vietnamese_date("Sáng mai 9h30", REF_NOW) == date(2026, 12, 8)
    assert parse_vietnamese_date("Ngày kia gặp nhau", REF_NOW) == date(2026, 12, 9)
    assert parse_vietnamese_date("Thứ 6 tuần sau họp", REF_NOW) == date(2026, 12, 18)

    assert parse_vietnamese_time("Tối mai 8h họp nhé") == time(20, 0)
    assert parse_vietnamese_time("Sáng mai 9h30") == time(9, 30)
    assert parse_vietnamese_time("2h chiều họp") == time(14, 0)
    assert parse_vietnamese_time("Họp 10h, nhắc trước 1 giờ") == time(10, 0)


def test_resolve_short_ids_maps_back_and_blocks_hallucinated_ids():
    req, ids = _make_request(["Họp 8h tối mai", "Chốt nhé"])
    ctx = build_context(req, reference_now=REF_NOW)

    assert resolve_short_ids(["m01", "M02", "M01"], ctx.short_id_to_uuid) == [ids[0], ids[1]]

    with pytest.raises(ValueError):
        resolve_short_ids(["M99"], ctx.short_id_to_uuid)

    with pytest.raises(ValueError):
        resolve_short_ids([str(ids[0])], ctx.short_id_to_uuid)


# ---------------------------------------------------------------------------
# 2. Unit tests cho llm_client.py (mock HTTP)
# ---------------------------------------------------------------------------


def _mock_ollama_response(content_obj: dict | str) -> dict:
    content = content_obj if isinstance(content_obj, str) else json.dumps(content_obj, ensure_ascii=False)
    return {"choices": [{"message": {"role": "assistant", "content": content}}]}


def test_llm_client_parses_scheduled_with_online_location():
    req, ids = _make_request(
        [
            "Tối mai 8h họp nhóm qua Google Meet nhé, nhắc trước 15 phút",
            "Chốt luôn",
            "@ai đặt lịch",
        ]
    )
    ctx = build_context(req, reference_now=REF_NOW)
    fake_llm_json = {
        "outcome": "scheduled",
        "evidenceShortIds": ["M01", "M02"],
        "reminder": {
            "title": "Họp nhóm",
            "startsAt": "2026-12-08T20:00:00+07:00",
            "timezone": TZ,
            "leadMinutes": 15,
            "location": "Google Meet",
        },
        "question": None,
    }

    with patch("llm_client._post_chat_completions", return_value=_mock_ollama_response(fake_llm_json)):
        result = analyze_with_ollama(req, context=ctx, config=OllamaConfig())

    assert result.outcome is Outcome.scheduled
    assert result.evidenceMessageIds == [ids[0], ids[1]]
    assert result.reminder is not None
    assert result.reminder.location == "Google Meet"
    assert result.reminder.leadMinutes == 15
    assert result.reminder.startsAt == datetime(2026, 12, 8, 20, 0, tzinfo=ZoneInfo(TZ))
    validate_pair(req, result)


def test_llm_client_rejects_hallucinated_short_id():
    req, _ = _make_request(["Tối mai 8h họp nhé", "Chốt"])
    ctx = build_context(req, reference_now=REF_NOW)
    fake_llm_json = {
        "outcome": "scheduled",
        "evidenceShortIds": ["M01", "M99"],
        "reminder": {
            "title": "Họp nhóm",
            "startsAt": "2026-12-08T20:00:00+07:00",
            "timezone": TZ,
            "leadMinutes": None,
            "location": None,
        },
        "question": None,
    }

    with patch("llm_client._post_chat_completions", return_value=_mock_ollama_response(fake_llm_json)):
        with pytest.raises(LLMClientError):
            analyze_with_ollama(req, context=ctx)


def test_llm_client_rejects_invalid_json_and_schema():
    req, _ = _make_request(["Họp 9h ngày 10/12/2026", "Chốt"])
    ctx = build_context(req, reference_now=REF_NOW)

    with patch("llm_client._post_chat_completions", return_value=_mock_ollama_response("{not valid json")):
        with pytest.raises(LLMClientError):
            analyze_with_ollama(req, context=ctx)

    bad_schema = {
        "outcome": "scheduled",
        "evidenceShortIds": ["M01"],
        "reminder": None,
        "question": None,
    }
    with patch("llm_client._post_chat_completions", return_value=_mock_ollama_response(bad_schema)):
        with pytest.raises(LLMClientError):
            analyze_with_ollama(req, context=ctx)


# ---------------------------------------------------------------------------
# 3. Tests công tắc AI_ENGINE và cơ chế fallback tự động trong analyzer.py
# ---------------------------------------------------------------------------


def test_default_engine_is_rule_and_does_not_call_ollama(monkeypatch):
    monkeypatch.delenv("AI_ENGINE", raising=False)
    req, _ = _make_request(["Họp lúc 10h ngày 10/12/2026", "Chốt 10h ngày 10/12/2026"])

    with patch("analyzer.analyze_with_ollama") as mock_ollama:
        result = analyzer.analyze_conversation(req)

    mock_ollama.assert_not_called()
    assert result.outcome is Outcome.scheduled
    assert result.reminder is not None
    assert result.reminder.startsAt == datetime(2026, 12, 10, 10, 0, tzinfo=ZoneInfo(TZ))


def test_hybrid_engine_uses_ollama_when_available(monkeypatch):
    monkeypatch.setenv("AI_ENGINE", "hybrid")
    req, ids = _make_request(
        [
            "Tối mai 8h họp nhóm qua Zoom nhé",
            "Chốt luôn",
            "@ai tạo lịch",
        ]
    )
    llm_result = AnalyzeResult(
        outcome=Outcome.scheduled,
        evidenceMessageIds=[ids[0], ids[1]],
        reminder={
            "title": "Họp nhóm",
            "startsAt": datetime(2026, 12, 8, 20, 0, tzinfo=ZoneInfo(TZ)),
            "timezone": TZ,
            "leadMinutes": None,
            "location": "Zoom",
        },
        question=None,
    )

    with patch("analyzer.analyze_with_ollama", return_value=llm_result) as mock_ollama, patch(
        "analyzer.analyze_conversation_rule"
    ) as mock_rule:
        result = analyzer.analyze_conversation(req)

    mock_ollama.assert_called_once()
    mock_rule.assert_not_called()
    assert result == llm_result


@pytest.mark.parametrize(
    "side_effect",
    [
        LLMClientError("Không thể kết nối Ollama"),
        LLMClientError("timed out"),
        LLMClientError("Nội dung LLM không phải JSON hợp lệ"),
        LLMClientError("LLM trả mã tin nhắn không hợp lệ: M99"),
    ],
)
def test_hybrid_engine_falls_back_to_rule_on_ollama_failure(monkeypatch, side_effect):
    monkeypatch.setenv("AI_ENGINE", "hybrid")
    req, ids = _make_request(
        [
            "Nhóm họp lúc 10h ngày 10/12/2026 tại Phòng B302 nhé",
            "Chốt 10h ngày 10/12/2026",
            "@ai lên lịch",
        ]
    )

    with patch("analyzer.analyze_with_ollama", side_effect=side_effect):
        result = analyzer.analyze_conversation(req)

    assert result.outcome is Outcome.scheduled
    assert result.reminder is not None
    assert result.reminder.startsAt == datetime(2026, 12, 10, 10, 0, tzinfo=ZoneInfo(TZ))
    assert result.reminder.location == "Phòng B302"
    assert ids[1] in result.evidenceMessageIds
    validate_pair(req, result)


def test_ollama_network_error_raises_llm_client_error_and_triggers_fallback(monkeypatch):
    monkeypatch.setenv("AI_ENGINE", "hybrid")
    req, _ = _make_request(["Họp 9h ngày 12/12/2026", "Chốt 9h ngày 12/12/2026"])

    with patch(
        "urllib.request.urlopen",
        side_effect=urllib.error.URLError("Connection refused"),
    ):
        result = analyzer.analyze_conversation(req)

    assert result.outcome is Outcome.scheduled
    assert result.reminder is not None
    assert result.reminder.startsAt == datetime(2026, 12, 12, 9, 0, tzinfo=ZoneInfo(TZ))


# ---------------------------------------------------------------------------
# 4. Integration tests gọi thật Ollama qwen2.5:3b trên máy local (KHÔNG fallback)
# ---------------------------------------------------------------------------


@pytest.mark.skipif(
    not _ollama_has_model("qwen2.5:3b"),
    reason="Ollama local hoặc model qwen2.5:3b chưa sẵn sàng",
)
def test_live_ollama_qwen25_scheduled_relative_date_and_online_location(monkeypatch):
    monkeypatch.setenv("AI_ENGINE", "hybrid")
    req, ids = _make_request(
        [
            "haha chào mọi người",
            "Tối mai 8h họp nhóm review sprint qua Google Meet nhé, nhắc trước 15 phút",
            "Ok chốt tối mai 8h qua Google Meet nhé",
            "@ai tạo lịch giúp nhóm",
        ]
    )
    # Gọi qua analyzer với spy trên fallback để bảo đảm KHÔNG rơi sang rule-based.
    with patch("analyzer.analyze_conversation_rule", side_effect=AssertionError("Fallback không được chạy!")):
        result = analyzer.analyze_conversation(req)

    validate_pair(req, result)
    assert result.outcome is Outcome.scheduled
    assert result.reminder is not None
    assert result.reminder.startsAt.hour == 20
    assert result.reminder.location is not None
    assert "meet" in result.reminder.location.lower()
    assert result.evidenceMessageIds


@pytest.mark.skipif(
    not _ollama_has_model("qwen2.5:3b"),
    reason="Ollama local hoặc model qwen2.5:3b chưa sẵn sàng",
)
def test_live_ollama_qwen25_needs_clarification(monkeypatch):
    monkeypatch.setenv("AI_ENGINE", "hybrid")
    req, _ = _make_request(
        [
            "Chiều mai họp lúc 14h nhé mọi người?",
            "Khoan, 14h mình kẹt lịch học, chuyển sang 16h được không?",
            "@ai xem giúp nhóm",
        ]
    )
    with patch("analyzer.analyze_conversation_rule", side_effect=AssertionError("Fallback không được chạy!")):
        result = analyzer.analyze_conversation(req)

    validate_pair(req, result)
    assert result.outcome is Outcome.needs_clarification
    assert result.question is not None
    assert result.reminder is None
    assert result.evidenceMessageIds


@pytest.mark.skipif(
    not _ollama_has_model("qwen2.5:3b"),
    reason="Ollama local hoặc model qwen2.5:3b chưa sẵn sàng",
)
def test_live_ollama_qwen25_no_action(monkeypatch):
    monkeypatch.setenv("AI_ENGINE", "hybrid")
    req, _ = _make_request(
        [
            "Hôm nay trời mát quá mọi người ơi",
            "Chiều nay đi uống trà sữa không?",
            "Tuần này chưa chốt lịch họp đâu nhé",
            "@ai kiểm tra giúp",
        ]
    )
    with patch("analyzer.analyze_conversation_rule", side_effect=AssertionError("Fallback không được chạy!")):
        result = analyzer.analyze_conversation(req)

    validate_pair(req, result)
    assert result.outcome is Outcome.no_action
    assert result.reminder is None
    assert result.question is None
    assert result.evidenceMessageIds == []
