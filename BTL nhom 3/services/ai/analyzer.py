"""Bộ phân tích hội thoại cho AI Service (W13-14: đã chốt giờ; W13-15: cần hỏi lại).

Chiến lược hiện tại: rule-based tiếng Việt tất định (không phụ thuộc SDK LLM ngoài),
đảm bảo đầu ra luôn khớp hợp đồng `AnalyzeRequest` -> `AnalyzeResult` trong `schemas.py`.
"""
from __future__ import annotations

import re
from datetime import date, datetime, time
from typing import Optional
from uuid import UUID
from zoneinfo import ZoneInfo

from schemas import (
    AnalyzeRequest,
    AnalyzeResult,
    ConversationMessage,
    Outcome,
    ReminderDraft,
    validate_pair,
)

# Các dấu hiệu chốt giờ (loại trừ phủ định như "chưa chốt", "không chốt").
_CONFIRM_RE = re.compile(
    r"(?<!chưa\s)(?<!không\s)\b(chốt|thống\s+nhất|nhất\s+trí|quyết\s+định)\b",
    re.IGNORECASE,
)

# Cách nói đồng thuận tự nhiên tiếng Việt không dùng từ khóa "chốt".
_NATURAL_CONFIRM_RE = re.compile(
    r"(?<!chưa\s)(?<!không\s)\b(ok|oke|okay|đồng\s+ý|vậy\s+cứ|cứ\s+thế|cứ\s+vậy|được\s+đấy|được\s+nha|được\s+nhé)\b",
    re.IGNORECASE,
)

# Phủ định chốt giờ tường minh -> giữ hành vi no_action (không hỏi lại, không tạo lịch).
_NEGATED_CONFIRM_RE = re.compile(
    r"\b(chưa|không)\s+(chốt|thống\s+nhất|nhất\s+trí|quyết\s+định|đồng\s+ý|ok|oke|okay)\b",
    re.IGNORECASE,
)

# Loại trừ câu hỏi nghi vấn khi xét đồng thuận tự nhiên (vd: "được không?", "ok không?").
_CONFIRM_QUESTION_EXCLUDE_RE = re.compile(
    r"(\?\s*$|\b(được\s+không|ok\s+không|ổn\s+không)\b)",
    re.IGNORECASE,
)

# Dấu hiệu tin ngoài lề (không thuộc ngữ cảnh lịch họp đang bàn).
_OFF_TOPIC_MARKER_RE = re.compile(
    r"\b(ngoài\s+lề|tiện\s+thể|lạc\s+đề|chuyện\s+ngoài)\b",
    re.IGNORECASE,
)
_OFF_TOPIC_CASUAL_RE = re.compile(
    r"\b(đi\s+ăn|ăn\s+trưa|ăn\s+tối|liên\s+hoan|nhậu|uống\s+nước|cà\s+phê|cafe|trà\s+sữa)\b",
    re.IGNORECASE,
)

# Nhận diện giờ kiểu Việt Nam: 8h30, 10h, 10h00, 10 giờ 15, 10:00 (+ sáng/trưa/chiều/tối).
_TIME_RE = re.compile(
    r"(?<!\d)(\d{1,2})(?:\s*(?:h|giờ)\s*(\d{1,2})?|:(\d{2}))"
    r"(?:\s*(sáng|trưa|chiều|tối))?(?!\d)",
    re.IGNORECASE,
)

# Nhận diện ngày dạng dd/mm/yyyy hoặc dd/mm (hỗ trợ cả dấu '-').
_DATE_RE = re.compile(
    r"(?<!\d)(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}))?(?!\d)"
)

# Nhận diện cấu hình nhắc trước: "nhắc trước 15 phút", "nhắc trước 1 giờ", ...
_LEAD_RE = re.compile(
    r"nhắc(?:\s+lịch)?\s+trước\s+(\d+)\s*(phút|p|giờ|tiếng|h)\b",
    re.IGNORECASE,
)

# Nhận diện địa điểm tường minh (tùy chọn).
_LOCATION_RE = re.compile(
    r"(?:địa\s+điểm\s*:\s*|tại\s+)(phòng\s+[^,.;!?]+|[^,.;!?]+)",
    re.IGNORECASE,
)

# Loại bỏ tiểu từ/từ cảm thán cuối câu dính vào tên địa điểm ("Phòng A nhé" -> "Phòng A").
_LOCATION_TRAILING_RE = re.compile(
    r"(?:\s+(?:nhé|nha|nhỉ|nhá|đi|luôn|đấy|ạ|mọi\s+người|cả\s+nhà|các\s+bạn|nhóm|giúp|với))+\s*$",
    re.IGNORECASE,
)


def _extract_time(text: str) -> Optional[time]:
    # Loại bỏ cụm thời lượng nhắc trước (vd: "nhắc trước 1 giờ") để tránh bắt nhầm thành 01:00.
    cleaned = _LEAD_RE.sub(" ", text)
    matches = list(_TIME_RE.finditer(cleaned))
    if not matches:
        return None
    # Nếu một tin nhắn nhắc nhiều mốc giờ, ưu tiên mốc cuối cùng trong câu.
    match = matches[-1]
    hour = int(match.group(1))
    minute_str = match.group(2) or match.group(3)
    minute = int(minute_str) if minute_str is not None else 0
    period = (match.group(4) or "").lower()

    if period in {"chiều", "tối"} and 1 <= hour <= 11:
        hour += 12
    elif period == "trưa" and 1 <= hour <= 11 and hour < 12:
        # Ví dụ: "1h trưa" -> 13:00; "11h trưa" giữ nguyên 11:00.
        if hour <= 3:
            hour += 12

    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        return None
    return time(hour=hour, minute=minute)


def _extract_date_parts(text: str) -> Optional[tuple[int, int, Optional[int]]]:
    matches = list(_DATE_RE.finditer(text))
    if not matches:
        return None
    match = matches[-1]
    day = int(match.group(1))
    month = int(match.group(2))
    year = int(match.group(3)) if match.group(3) else None
    if not (1 <= day <= 31 and 1 <= month <= 12):
        return None
    return day, month, year


def _extract_lead_minutes(text: str) -> Optional[int]:
    match = _LEAD_RE.search(text)
    if not match:
        return None
    value = int(match.group(1))
    unit = match.group(2).lower()
    if unit in {"giờ", "tiếng", "h"}:
        return value * 60
    return value


def _extract_location(text: str) -> Optional[str]:
    match = _LOCATION_RE.search(text)
    if not match:
        return None
    loc = match.group(1).strip()
    loc = _LOCATION_TRAILING_RE.sub("", loc).strip()
    return loc or None


def _infer_title(messages: list[ConversationMessage]) -> str:
    combined = " ".join(m.text.lower() for m in messages)
    if "họp" in combined:
        return "Họp nhóm"
    return "Lịch hẹn nhóm"


def _resolve_date(
    confirmed_msg: ConversationMessage,
    prior_messages: list[ConversationMessage],
    tz: ZoneInfo,
    evidence: set[UUID],
) -> Optional[date]:
    confirmed_parts = _extract_date_parts(confirmed_msg.text)

    # Tìm năm gần nhất được nêu trong hội thoại (nếu tin chốt chỉ ghi dd/mm).
    inferred_year: Optional[int] = None
    fallback_date_parts: Optional[tuple[int, int, Optional[int]]] = None
    for msg in reversed(prior_messages):
        parts = _extract_date_parts(msg.text)
        if parts is None:
            continue
        if fallback_date_parts is None:
            fallback_date_parts = parts
            if confirmed_parts is None:
                evidence.add(msg.id)
        if parts[2] is not None and inferred_year is None:
            inferred_year = parts[2]

    if confirmed_parts is not None:
        day, month, year = confirmed_parts
        final_year = year or inferred_year or datetime.now(tz).year
        try:
            return date(final_year, month, day)
        except ValueError:
            return None

    if fallback_date_parts is not None:
        day, month, year = fallback_date_parts
        final_year = year or inferred_year or datetime.now(tz).year
        try:
            return date(final_year, month, day)
        except ValueError:
            return None

    return None


def _format_time_vi(t: time) -> str:
    if t.minute == 0:
        return f"{t.hour}h"
    return f"{t.hour}h{t.minute:02d}"


def _join_options(options: list[str]) -> str:
    if len(options) <= 1:
        return options[0] if options else ""
    if len(options) == 2:
        return f"{options[0]} hay {options[1]}"
    return f"{', '.join(options[:-1])} hay {options[-1]}"


def _is_bot_trigger_message(msg: ConversationMessage) -> bool:
    return msg.text.lstrip().lower().startswith("@ai")


def _is_off_topic_message(msg: ConversationMessage) -> bool:
    text = msg.text
    if _OFF_TOPIC_MARKER_RE.search(text):
        return True
    if _OFF_TOPIC_CASUAL_RE.search(text) and "họp" not in text.lower():
        return True
    return False


def _is_natural_confirmation(msg: ConversationMessage) -> bool:
    text = msg.text
    if _NEGATED_CONFIRM_RE.search(text):
        return False
    if _CONFIRM_QUESTION_EXCLUDE_RE.search(text):
        return False
    return bool(_NATURAL_CONFIRM_RE.search(text))


def _detect_clarification(messages: list[ConversationMessage]) -> Optional[AnalyzeResult]:
    """Phát hiện hội thoại còn bất đồng về giờ/ngày họp (chưa chốt) để hỏi lại."""
    if any(_NEGATED_CONFIRM_RE.search(msg.text) for msg in messages):
        return None

    distinct_times: list[time] = []
    time_evidence_ids: list[UUID] = []
    distinct_dates: list[tuple[int, int]] = []
    date_evidence_ids: list[UUID] = []

    for msg in messages:
        if _is_bot_trigger_message(msg) or _is_off_topic_message(msg):
            continue

        proposed_time = _extract_time(msg.text)
        if proposed_time is not None:
            if proposed_time not in distinct_times:
                distinct_times.append(proposed_time)
            if msg.id not in time_evidence_ids:
                time_evidence_ids.append(msg.id)

        proposed_date = _extract_date_parts(msg.text)
        if proposed_date is not None:
            day_month = (proposed_date[0], proposed_date[1])
            if day_month not in distinct_dates:
                distinct_dates.append(day_month)
            if msg.id not in date_evidence_ids:
                date_evidence_ids.append(msg.id)

    if len(distinct_times) >= 2:
        time_opts = _join_options([_format_time_vi(t) for t in distinct_times])
        if len(distinct_dates) == 1:
            day, month = distinct_dates[0]
            question = f"Nhóm chọn họp lúc {time_opts} ngày {day:02d}/{month:02d}?"
            evidence_ids = time_evidence_ids
        elif len(distinct_dates) >= 2:
            date_opts = _join_options([f"{d:02d}/{m:02d}" for d, m in distinct_dates])
            question = f"Nhóm chọn họp lúc {time_opts} vào ngày {date_opts}?"
            evidence_set = set(time_evidence_ids) | set(date_evidence_ids)
            evidence_ids = [msg.id for msg in messages if msg.id in evidence_set]
        else:
            question = f"Nhóm chọn họp lúc {time_opts}?"
            evidence_ids = time_evidence_ids

        return AnalyzeResult(
            outcome=Outcome.needs_clarification,
            evidenceMessageIds=evidence_ids,
            reminder=None,
            question=question,
        )

    if len(distinct_dates) >= 2:
        date_opts = _join_options([f"{d:02d}/{m:02d}" for d, m in distinct_dates])
        if len(distinct_times) == 1:
            question = (
                f"Nhóm chọn họp lúc {_format_time_vi(distinct_times[0])} ngày {date_opts}?"
            )
        else:
            question = f"Nhóm chọn họp ngày {date_opts}?"
        return AnalyzeResult(
            outcome=Outcome.needs_clarification,
            evidenceMessageIds=date_evidence_ids,
            reminder=None,
            question=question,
        )

    return None


def analyze_conversation(request: AnalyzeRequest) -> AnalyzeResult:
    """Phân tích hội thoại để trích xuất lịch nhắc hoặc câu hỏi làm rõ."""
    tz = ZoneInfo(request.timezone)
    messages = request.messages
    trigger_msg = next((m for m in messages if m.id == request.triggerMessageId), None)

    # Nếu có focusMessageId, giới hạn nhánh phân tích đến đúng tin nhắn được chọn.
    if request.focusMessageId is not None:
        focus_idx = next(i for i, m in enumerate(messages) if m.id == request.focusMessageId)
        scoped_messages = messages[: focus_idx + 1]
    else:
        scoped_messages = messages

    # 1. Tìm tin chốt giờ mới nhất theo seq trong phạm vi đang xét.
    confirmed_idx: Optional[int] = None
    has_negated_confirm = False
    for idx, msg in enumerate(scoped_messages):
        if _is_bot_trigger_message(msg) or _is_off_topic_message(msg):
            continue
        if _NEGATED_CONFIRM_RE.search(msg.text):
            has_negated_confirm = True
            continue
        if _CONFIRM_RE.search(msg.text):
            confirmed_idx = idx
            has_negated_confirm = False
        elif _is_natural_confirmation(msg):
            has_time_or_date = (
                _extract_time(msg.text) is not None
                or _extract_date_parts(msg.text) is not None
            )
            previous = scoped_messages[idx - 1] if idx else None
            replies_to_proposal = (
                previous is not None
                and not _is_off_topic_message(previous)
                and not _is_bot_trigger_message(previous)
                and (_extract_time(previous.text) is not None or _extract_date_parts(previous.text) is not None)
                and not re.search(r"\b(cảm ơn|cám ơn|thanks)\b", msg.text, re.IGNORECASE)
            )
            if has_time_or_date or (replies_to_proposal and not has_negated_confirm):
                confirmed_idx = idx
                has_negated_confirm = False

    if confirmed_idx is None:
        clarification = _detect_clarification(scoped_messages)
        if clarification is not None:
            validate_pair(request, clarification)
            return clarification
        return AnalyzeResult(
            outcome=Outcome.no_action,
            evidenceMessageIds=[],
            reminder=None,
            question=None,
        )

    confirmed_msg = scoped_messages[confirmed_idx]
    prior_messages = scoped_messages[:confirmed_idx]
    relevant_prior = [
        m for m in prior_messages if not _is_bot_trigger_message(m) and not _is_off_topic_message(m)
    ]
    evidence = {confirmed_msg.id}

    # 2. Xác định giờ từ tin chốt; nếu tin chốt không ghi giờ thì kế thừa đề xuất gần nhất.
    resolved_time = _extract_time(confirmed_msg.text)
    if resolved_time is None:
        for msg in reversed(relevant_prior):
            candidate = _extract_time(msg.text)
            if candidate is not None:
                resolved_time = candidate
                evidence.add(msg.id)
                break

    # 3. Xác định ngày từ tin chốt (kế thừa năm từ ngữ cảnh nếu tin chốt chỉ ghi dd/mm).
    resolved_date = _resolve_date(confirmed_msg, relevant_prior, tz, evidence)

    if resolved_time is None or resolved_date is None:
        return AnalyzeResult(
            outcome=Outcome.no_action,
            evidenceMessageIds=[],
            reminder=None,
            question=None,
        )

    starts_at = datetime.combine(resolved_date, resolved_time, tzinfo=tz)

    # 4. Xác định cấu hình nhắc trước (ưu tiên tin chốt -> tin @ai -> ngữ cảnh lịch hiện tại; mặc định None).
    lead_minutes = _extract_lead_minutes(confirmed_msg.text)
    if lead_minutes is None and trigger_msg is not None and trigger_msg.id != confirmed_msg.id:
        lead_minutes = _extract_lead_minutes(trigger_msg.text)
        if lead_minutes is not None:
            evidence.add(trigger_msg.id)
    if lead_minutes is None:
        for msg in reversed(relevant_prior):
            candidate_lead = _extract_lead_minutes(msg.text)
            if candidate_lead is not None:
                evidence.add(msg.id)
                lead_minutes = candidate_lead
                break

    # 5. Xác định tiêu đề và địa điểm (nếu có).
    title = _infer_title(relevant_prior + [confirmed_msg])
    location = _extract_location(confirmed_msg.text)
    if location is None:
        for msg in reversed(relevant_prior):
            candidate_loc = _extract_location(msg.text)
            if candidate_loc is not None:
                evidence.add(msg.id)
                location = candidate_loc
                break

    result = AnalyzeResult(
        outcome=Outcome.scheduled,
        evidenceMessageIds=[m.id for m in messages if m.id in evidence],
        reminder=ReminderDraft(
            title=title,
            startsAt=starts_at,
            timezone=request.timezone,
            leadMinutes=lead_minutes,
            location=location,
        ),
        question=None,
    )
    validate_pair(request, result)
    return result
