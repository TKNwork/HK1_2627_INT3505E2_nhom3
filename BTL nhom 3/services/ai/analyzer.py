"""Bộ phân tích hội thoại cho AI Service (W13-14: nhánh hội thoại đã chốt giờ).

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


def _extract_time(text: str) -> Optional[time]:
    matches = list(_TIME_RE.finditer(text))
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


def analyze_conversation(request: AnalyzeRequest) -> AnalyzeResult:
    """Phân tích hội thoại để trích xuất lịch nhắc khi nhóm đã chốt giờ."""
    tz = ZoneInfo(request.timezone)
    messages = request.messages

    # 1. Tìm tin chốt giờ mới nhất theo seq.
    confirmed_idx: Optional[int] = None
    for idx, msg in enumerate(messages):
        if _CONFIRM_RE.search(msg.text):
            confirmed_idx = idx

    if confirmed_idx is None:
        return AnalyzeResult(
            outcome=Outcome.no_action,
            evidenceMessageIds=[],
            reminder=None,
            question=None,
        )

    confirmed_msg = messages[confirmed_idx]
    prior_messages = messages[:confirmed_idx]
    evidence_ids: list[UUID] = [confirmed_msg.id]

    # 2. Xác định giờ từ tin chốt; nếu tin chốt không ghi giờ thì kế thừa đề xuất gần nhất.
    resolved_time = _extract_time(confirmed_msg.text)
    if resolved_time is None:
        for msg in reversed(prior_messages):
            candidate = _extract_time(msg.text)
            if candidate is not None:
                resolved_time = candidate
                if msg.id not in evidence_ids:
                    evidence_ids.insert(0, msg.id)
                break

    # 3. Xác định ngày từ tin chốt (kế thừa năm từ ngữ cảnh nếu tin chốt chỉ ghi dd/mm).
    resolved_date = _resolve_date(confirmed_msg, prior_messages, tz)

    if resolved_time is None or resolved_date is None:
        return AnalyzeResult(
            outcome=Outcome.no_action,
            evidenceMessageIds=[],
            reminder=None,
            question=None,
        )

    starts_at = datetime.combine(resolved_date, resolved_time, tzinfo=tz)

    # 4. Xác định cấu hình nhắc trước (leadMinutes = None nếu không nêu rõ).
    lead_minutes = _extract_lead_minutes(confirmed_msg.text)
    if lead_minutes is None:
        for msg in reversed(messages):
            if msg.id == confirmed_msg.id:
                continue
            candidate_lead = _extract_lead_minutes(msg.text)
            if candidate_lead is not None:
                lead_minutes = candidate_lead
                break

    # 5. Xác định tiêu đề và địa điểm (nếu có).
    title = _infer_title(messages)
    location = _extract_location(confirmed_msg.text)
    if location is None:
        for msg in reversed(prior_messages):
            candidate_loc = _extract_location(msg.text)
            if candidate_loc is not None:
                location = candidate_loc
                break

    result = AnalyzeResult(
        outcome=Outcome.scheduled,
        evidenceMessageIds=evidence_ids,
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
