"""Bộ phân tích hội thoại cho AI Service (W13-14: đã chốt giờ; W13-15: cần hỏi lại).

Chiến lược hiện tại: rule-based tiếng Việt tất định (không phụ thuộc SDK LLM ngoài),
đảm bảo đầu ra luôn khớp hợp đồng `AnalyzeRequest` -> `AnalyzeResult` trong `schemas.py`.

Vai trò SOA: file này chứa phần *thay đổi được* nằm sau hợp đồng.
- `analyze_conversation`: công tắc chọn engine theo biến môi trường AI_ENGINE (rule | hybrid).
  Core không biết engine nào chạy nên đổi engine không cần sửa Core (loose coupling).
- `analyze_conversation_rule`: engine bộ luật, tất định, chạy offline, cũng là đường lui (fallback).
- Engine hybrid: context_builder -> llm_client (Ollama) -> validate_pair. Lỗi bất kỳ thì rơi về rule
  (fault tolerance / graceful degradation).
"""
from __future__ import annotations

import logging
import os
import re
from datetime import date, datetime, time
from typing import Optional
from uuid import UUID
from zoneinfo import ZoneInfo

from context_builder import build_context, normalize_teencode
from llm_client import analyze_with_ollama
from schemas import (
    AnalyzeRequest,
    AnalyzeResult,
    ConversationMessage,
    Outcome,
    ReminderDraft,
    validate_pair,
)

logger = logging.getLogger(__name__)

# Hai engine được phép. Giá trị khác trong AI_ENGINE được coi như "rule" (xem get_ai_engine).
VALID_AI_ENGINES = ("rule", "hybrid")

# ===== Nhóm biểu thức chính quy (regex) nhận diện ý định và dữ kiện trong tiếng Việt =====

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

# Phản đối hoặc đề xuất đổi lịch sau lời chốt trước đó -> cần hỏi lại nếu chưa chốt lại.
_OBJECTION_RE = re.compile(
    r"\b(khoan|không\s+(?:họp|đi|tham\s+gia|kịp|ổn|tiện)(?:\s+được)?|"
    r"(?:đổi|chuyển|dời|lùi)\s+sang|(?:đổi|chuyển)\s+thành|sang\s+lúc)\b",
    re.IGNORECASE,
)

# Rút lại / chưa chốt (ngoài "chưa|không + chốt"): "khoan đã", "đừng tạo lịch vội", "chưa chắc"...
# Tin mang tín hiệu này ở cuối hội thoại thắng mọi lời "chốt" ở tin cũ.
_RETRACT_RE = re.compile(
    r"\b(?:khoan\s+đã|khoan\s+(?:chốt|tạo|đặt)|"
    r"đừng\s+(?:vội\s+)?(?:tạo|đặt|lên|lập|chốt|set)|"
    r"chưa\s+(?:nên\s+|thể\s+|có\s+)?(?:tạo|đặt|lên|lập)\s+lịch|"
    r"chưa\s+(?:có\s+|hề\s+)?(?:thống\s+nhất|chốt|quyết\s+định|nhất\s+trí|đồng\s+ý|xác\s+nhận|chắc|xong|rõ)|"
    r"chưa\s+ai\s+(?:chốt|đồng\s+ý|xác\s+nhận)|"
    r"(?:vội|đợi|chờ)\s+(?:đã|chút)\s+(?:đừng|chưa)|chưa\s+vội)\b",
    re.IGNORECASE,
)

# Hủy / hoãn hẳn cuộc họp -> no_action (không tạo lịch, không hỏi lại).
_CANCEL_RE = re.compile(
    r"\b(?:(?:hủy|huỷ|dẹp|bỏ|hoãn|cancel)\s+(?:hẳn\s+|luôn\s+)?(?:kèo|lịch|họp|buổi|cuộc|cái)|"
    r"(?:hủy|huỷ|dẹp|hoãn)\s+(?:luôn|đi|hết|nhé|nha)|"
    r"(?:không|khỏi|chẳng)\s+(?:cần\s+)?họp\s+(?:nữa|đâu)|"
    r"(?:khỏi|nghỉ)\s+họp|không\s+cần\s+họp|"
    r"thôi\b[^.!?]*\b(?:nghỉ|không\s+họp|khỏi|hủy|huỷ|bỏ|dẹp|hoãn))\b",
    re.IGNORECASE,
)

# Chuyện đời thường chen ngang có giờ (thi, khám bệnh...) -> không phải lịch họp nhóm.
_ACTIVITY_NOISE_RE = re.compile(
    r"\b(thi|kiểm\s+tra|đi\s+học|có\s+lớp|đi\s+làm|khám\s+bệnh|đi\s+ngủ|bay|nộp\s+bài)\b",
    re.IGNORECASE,
)
_MEETING_WORD_RE = re.compile(r"\b(họp|lịch|hẹn|gặp|meeting|call|chốt|ok|đồng\s+ý|dời|đổi|chuyển|lùi|khoan|bận|kẹt|sang)\b", re.IGNORECASE)

# Từ chỉ thời điểm mơ hồ (không có giờ/ngày cụ thể để dựng lịch).
_VAGUE_WHEN_RE = re.compile(
    r"\b(sáng|trưa|chiều|tối|đêm|mai|mốt|hôm\s+nay|cuối\s+tuần|tuần\s+(?:này|sau|tới)|thứ\s*[2-7]|chủ\s+nhật)\b",
    re.IGNORECASE,
)

# Buổi đứng ngay trước giờ: "tối mai 8h", "sáng 9h30", "chiều lúc 2h".
_PERIOD_BEFORE_RE = re.compile(
    r"\b(sáng|trưa|chiều|tối|đêm)(?:\s+(?:nay|mai|ngày\s+mai|ngày\s+kia|mốt|thứ\s*[2-7]|chủ\s+nhật))?\s*(?:lúc\s+|vào\s+)?$",
    re.IGNORECASE,
)

# Loại trừ câu hỏi nghi vấn khi xét lời chốt (vd: "chốt 15h được không?").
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


# ===== Nhóm hàm trích xuất dữ kiện (giờ, ngày, nhắc trước, địa điểm, tiêu đề) =====

def _time_from_match(match: re.Match[str], prefix: str) -> Optional[time]:
    """Đổi một kết quả khớp _TIME_RE thành time 24h; buổi đứng sau hoặc ngay trước giờ đều được tính."""
    hour = int(match.group(1))
    minute_str = match.group(2) or match.group(3)
    minute = int(minute_str) if minute_str is not None else 0
    period = (match.group(4) or "").lower()
    if not period:
        before = _PERIOD_BEFORE_RE.search(prefix)
        if before:
            period = before.group(1).lower()

    if period in {"chiều", "tối", "đêm"} and 1 <= hour <= 11:
        hour += 12
    elif period == "trưa" and 1 <= hour <= 3:
        # Ví dụ: "1h trưa" -> 13:00; "11h trưa" giữ nguyên 11:00.
        hour += 12

    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        return None
    return time(hour=hour, minute=minute)


def _extract_time(text: str) -> Optional[time]:
    """Lấy mốc giờ 24h từ câu tiếng Việt (8h30, 10 giờ 15, 10:00, kèm sáng/trưa/chiều/tối).
    Nếu có nhiều mốc, lấy mốc cuối; mệnh đề chuyện đời thường ("mai 7h30 mình thi") bị bỏ qua
    khi còn mệnh đề họp. Trả None nếu không có.
    """
    # Loại bỏ cụm thời lượng nhắc trước (vd: "nhắc trước 1 giờ") để tránh bắt nhầm thành 01:00.
    cleaned = _LEAD_RE.sub(" ", text)
    found: list[tuple[bool, time]] = []  # (là mệnh đề nhiễu?, giờ)
    for clause in re.split(r"[,;.!?\n]", cleaned):
        noisy = bool(_ACTIVITY_NOISE_RE.search(clause)) and not re.search(r"\bhọp\b", clause, re.I)
        for match in _TIME_RE.finditer(clause):
            parsed = _time_from_match(match, clause[: match.start()])
            if parsed is not None:
                found.append((noisy, parsed))
    if not found:
        return None
    clean = [t for noisy, t in found if not noisy]
    # Nếu một tin nhắc nhiều mốc giờ, ưu tiên mốc cuối cùng trong câu.
    return (clean or [t for _, t in found])[-1]


def _extract_date_parts(text: str) -> Optional[tuple[int, int, Optional[int]]]:
    """Lấy (ngày, tháng, năm hoặc None) từ dạng dd/mm hoặc dd/mm/yyyy; lấy mốc cuối trong câu."""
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
    """Đọc "nhắc trước N phút/giờ" và đổi ra phút. Trả None nếu hội thoại không nêu."""
    match = _LEAD_RE.search(text)
    if not match:
        return None
    value = int(match.group(1))
    unit = match.group(2).lower()
    if unit in {"giờ", "tiếng", "h"}:
        return value * 60
    return value


def _extract_location(text: str) -> Optional[str]:
    """Lấy địa điểm sau "tại" hoặc "địa điểm:"; bỏ tiểu từ cuối câu như "nhé", "nha"."""
    match = _LOCATION_RE.search(text)
    if not match:
        return None
    loc = match.group(1).strip()
    loc = _LOCATION_TRAILING_RE.sub("", loc).strip()
    return loc or None


def _infer_title(messages: list[ConversationMessage]) -> str:
    """Đặt tiêu đề lịch: có chữ "họp" thì "Họp nhóm", ngược lại "Lịch hẹn nhóm"."""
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
    """Xác định ngày họp: ưu tiên ngày trong tin chốt, nếu không có thì lấy ngày gần nhất ở tin trước.
    Thiếu năm thì kế thừa năm trong hội thoại, cuối cùng mới dùng năm hiện tại.
    Ghi thêm vào `evidence` các tin đã dùng làm căn cứ. Trả None nếu không dựng được ngày hợp lệ.
    """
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
    """Định dạng giờ cho câu hỏi tiếng Việt: 14:00 thành "14h", 14:30 thành "14h30"."""
    if t.minute == 0:
        return f"{t.hour}h"
    return f"{t.hour}h{t.minute:02d}"


def _join_options(options: list[str]) -> str:
    """Nối các lựa chọn thành câu tự nhiên: "A", "A hay B", "A, B hay C"."""
    if len(options) <= 1:
        return options[0] if options else ""
    if len(options) == 2:
        return f"{options[0]} hay {options[1]}"
    return f"{', '.join(options[:-1])} hay {options[-1]}"


# ===== Nhóm hàm phân loại tin nhắn (tin gọi bot, ngoài lề, đồng thuận) =====

def _is_bot_trigger_message(msg: ConversationMessage) -> bool:
    """True nếu tin bắt đầu bằng "@ai" (tin gọi bot, không mang nội dung lịch)."""
    return msg.text.lstrip().lower().startswith("@ai")


def _is_off_topic_message(msg: ConversationMessage) -> bool:
    """True nếu tin là chuyện ngoài lề (ăn uống, cà phê...) và không nhắc đến họp."""
    text = msg.text
    if _OFF_TOPIC_MARKER_RE.search(text):
        return True
    if _OFF_TOPIC_CASUAL_RE.search(text) and "họp" not in text.lower():
        return True
    # Chuyện đời thường có giờ ("mai 7h30 mình thi") không liên quan lịch họp, trừ khi đang đổi/bàn lịch.
    if _ACTIVITY_NOISE_RE.search(text) and not _MEETING_WORD_RE.search(text):
        return True
    return False


def _is_cancel_message(msg: ConversationMessage) -> bool:
    """True nếu tin hủy/hoãn hẳn cuộc họp ("hủy kèo họp", "thôi mai nghỉ không họp nữa")."""
    return bool(_CANCEL_RE.search(normalize_teencode(msg.text)))


def _is_retract_message(msg: ConversationMessage) -> bool:
    """True nếu tin rút lại/chưa chốt ("chưa chốt", "khoan đã", "đừng tạo lịch vội")."""
    text = normalize_teencode(msg.text)
    if _NEGATED_CONFIRM_RE.search(text):
        return True
    # "Khoan đã, 8h mình bận, dời sang 9h" là đề xuất đổi giờ (xử lý như phản đối), không phải rút lại trơn.
    has_new_when = _extract_time(text) is not None or _extract_date_parts(text) is not None
    return bool(_RETRACT_RE.search(text)) and not has_new_when


def _is_natural_confirmation(msg: ConversationMessage) -> bool:
    """True nếu tin đồng thuận kiểu tự nhiên ("ok", "đồng ý"...), loại trừ phủ định và câu hỏi."""
    text = msg.text
    if _NEGATED_CONFIRM_RE.search(text):
        return False
    if _CONFIRM_QUESTION_EXCLUDE_RE.search(text):
        return False
    return bool(_NATURAL_CONFIRM_RE.search(text))


# ===== Nhóm hàm tạo câu hỏi lại khi hội thoại chưa thống nhất =====

def _detect_clarification(
    messages: list[ConversationMessage],
    fallback_date: Optional[tuple[int, int]] = None,
) -> Optional[AnalyzeResult]:
    """Phát hiện hội thoại còn bất đồng về giờ/ngày họp (chưa chốt) để hỏi lại."""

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
        effective_dates = distinct_dates or ([fallback_date] if fallback_date is not None else [])
        if len(effective_dates) == 1:
            day, month = effective_dates[0]
            question = f"Nhóm chọn họp lúc {time_opts} ngày {day:02d}/{month:02d}?"
            evidence_ids = time_evidence_ids
        elif len(effective_dates) >= 2:
            date_opts = _join_options([f"{d:02d}/{m:02d}" for d, m in effective_dates])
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


# ===== Công tắc engine và điểm vào chính =====

def get_ai_engine() -> str:
    """Đọc công tắc AI_ENGINE từ biến môi trường ('rule' mặc định, hoặc 'hybrid')."""
    raw = os.getenv("AI_ENGINE", "rule").strip().lower()
    if raw == "hybrid":
        return "hybrid"
    return "rule"


def _find_objections(
    post_confirm_messages: list[ConversationMessage],
    resolved_time: Optional[time],
    resolved_date: Optional[date],
) -> list[ConversationMessage]:
    """Tìm các tin SAU lời chốt mà phản đối hoặc đề xuất giờ/ngày khác (chưa ai chốt lại)."""
    objection_msgs: list[ConversationMessage] = []
    for msg in post_confirm_messages:
        msg_time = _extract_time(msg.text)
        msg_date = _extract_date_parts(msg.text)
        has_diff_time = (
            msg_time is not None and resolved_time is not None and msg_time != resolved_time
        )
        has_diff_date = (
            msg_date is not None
            and resolved_date is not None
            and (msg_date[0], msg_date[1]) != (resolved_date.day, resolved_date.month)
        )
        objection_text = re.sub(r"\bkhông\s+(?:bận|kẹt)\b", "", msg.text, flags=re.I)
        alternative = re.search(r"\b(họp|lịch họp|giờ họp|hay là|thay vào|rảnh)\b", msg.text, re.I)
        disagrees = re.search(r"\bkhông\s+đồng\s+ý\b", msg.text, re.I)
        asks_to_confirm = _CONFIRM_RE.search(msg.text) and _CONFIRM_QUESTION_EXCLUDE_RE.search(msg.text)
        # "Bận gửi slide lúc 9h, 10h họp được" chỉ nêu việc bận ở mốc khác.
        busy_at_meeting = any(
            re.search(r"\b(?:bận|kẹt)\b", clause, re.I)
            and (_extract_time(clause) in (None, resolved_time))
            for clause in re.split(r"[,;.!?]", objection_text)
        )
        if (
            disagrees
            or _OBJECTION_RE.search(objection_text)
            or busy_at_meeting
            or ((alternative or asks_to_confirm) and (has_diff_time or has_diff_date))
        ):
            objection_msgs.append(msg)
    return objection_msgs


def _scan_confirmation(
    scoped_messages: list[ConversationMessage],
) -> tuple[Optional[int], bool, Optional[int]]:
    """Quét hội thoại theo thứ tự thời gian, trả (chỉ số tin chốt mới nhất, có phủ định/chưa chốt, chỉ số tin hủy).
    Diễn biến MỚI NHẤT thắng: hủy hoặc rút lại ở cuối hội thoại xóa mọi lời chốt cũ.
    """
    confirmed_idx: Optional[int] = None
    has_negated_confirm = False
    cancel_idx: Optional[int] = None
    for idx, msg in enumerate(scoped_messages):
        if _is_off_topic_message(msg):
            continue
        if _is_cancel_message(msg):
            confirmed_idx = None
            has_negated_confirm = False
            cancel_idx = idx
            continue
        if _is_bot_trigger_message(msg):
            # Tin gọi bot không mang lịch nhưng vẫn có thể kèm phủ định ("@AI chưa chốt đâu").
            if _is_retract_message(msg):
                confirmed_idx = None
                has_negated_confirm = True
            continue
        if _is_retract_message(msg):
            if confirmed_idx is not None and re.search(r"\bkhông\s+đồng\s+ý\b", msg.text, re.I):
                continue  # A disagreement after confirmation is handled below.
            confirmed_idx = None
            has_negated_confirm = True
            continue
        if _CONFIRM_RE.search(msg.text) and not _CONFIRM_QUESTION_EXCLUDE_RE.search(msg.text):
            confirmed_idx = idx
            has_negated_confirm = False
            cancel_idx = None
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
                cancel_idx = None
        elif cancel_idx is not None and (
            _extract_time(msg.text) is not None or _extract_date_parts(msg.text) is not None
        ) and re.search(r"\b(họp|lịch|hẹn|gặp)\b", msg.text, re.I):
            cancel_idx = None  # Đề xuất họp mới sau khi hủy: mở lại cuộc bàn.
    return confirmed_idx, has_negated_confirm, cancel_idx


def analyze_conversation_rule(request: AnalyzeRequest) -> AnalyzeResult:
    """Phân tích hội thoại bằng bộ luật tiếng Việt tất định (mốc baseline Pha 1 & lớp fallback)."""
    tz = ZoneInfo(request.timezone)
    messages = request.messages
    trigger_msg = next((m for m in messages if m.id == request.triggerMessageId), None)

    # Nếu có focusMessageId, giới hạn nhánh phân tích đến đúng tin nhắn được chọn.
    if request.focusMessageId is not None:
        focus_idx = next(i for i, m in enumerate(messages) if m.id == request.focusMessageId)
        scoped_messages = messages[: focus_idx + 1]
    else:
        scoped_messages = messages

    # 1. Tìm tin chốt giờ mới nhất (hủy/rút lại ở cuối hội thoại thắng lời chốt cũ).
    confirmed_idx, has_negated_confirm, cancel_idx = _scan_confirmation(scoped_messages)

    # Nhánh A: chưa có lời chốt. Có thể vẫn cần hỏi lại (nhiều mốc giờ/ngày) hoặc bỏ qua.
    if confirmed_idx is None:
        if cancel_idx is not None:
            return AnalyzeResult(
                outcome=Outcome.no_action, evidenceMessageIds=[], reminder=None, question=None
            )
        clarification = None if has_negated_confirm else _detect_clarification(scoped_messages)
        if clarification is not None:
            validate_pair(request, clarification)
            return clarification
        if not has_negated_confirm and trigger_msg and re.search(
            r"^\s*@ai\s+(?:tạo|đặt|lên)\s+lịch\b", trigger_msg.text, re.I
        ):
            # A direct request is actionable even without a preceding confirmation.
            context = [
                m for m in scoped_messages if m.seq < trigger_msg.seq
                and not _is_off_topic_message(m) and not _is_bot_trigger_message(m)
            ]
            sources = {trigger_msg.id}
            requested_time = _extract_time(trigger_msg.text)
            if requested_time is None:
                for msg in reversed(context):
                    requested_time = _extract_time(msg.text)
                    if requested_time is not None:
                        sources.add(msg.id)
                        break
            requested_date = _resolve_date(trigger_msg, context, tz, sources)
            question = None
            if requested_time is not None and requested_date is None:
                question = f"Nhóm định họp lúc {_format_time_vi(requested_time)} vào ngày nào?"
            elif requested_date is not None and requested_time is None:
                question = f"Nhóm định họp ngày {requested_date:%d/%m} lúc mấy giờ?"
            if question:
                return AnalyzeResult(outcome=Outcome.needs_clarification, reminder=None,
                                     question=question, evidenceMessageIds=[m.id for m in messages if m.id in sources])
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

    # 3b. Trích xuất địa điểm sớm để dùng cho cả nhánh scheduled lẫn câu hỏi bổ sung giờ/ngày.
    location = _extract_location(confirmed_msg.text)
    if location is None:
        for msg in reversed(relevant_prior):
            candidate_loc = _extract_location(msg.text)
            if candidate_loc is not None:
                evidence.add(msg.id)
                location = candidate_loc
                break

    # 3c. Kiểm tra phản đối hoặc đề xuất mâu thuẫn xuất hiện SAU lời chốt mà chưa chốt lại.
    post_confirm_messages = [
        m
        for m in scoped_messages[confirmed_idx + 1 :]
        if not _is_bot_trigger_message(m) and not _is_off_topic_message(m)
    ]
    objection_msgs = _find_objections(post_confirm_messages, resolved_time, resolved_date)

    if objection_msgs:
        fallback_day_month = (
            (resolved_date.day, resolved_date.month) if resolved_date is not None else None
        )
        clarification = _detect_clarification(
            [confirmed_msg, *objection_msgs],
            fallback_date=fallback_day_month,
        )
        if clarification is not None:
            validate_pair(request, clarification)
            return clarification

        obj_evidence_ids = [confirmed_msg.id]
        for msg in objection_msgs:
            if msg.id not in obj_evidence_ids:
                obj_evidence_ids.append(msg.id)
        alt_times: list[time] = []
        for msg in objection_msgs:
            alt = _extract_time(msg.text)
            if alt is not None and alt != resolved_time and alt not in alt_times:
                alt_times.append(alt)
        if resolved_time is not None and alt_times:
            # Giờ mới chưa ai xác nhận: hỏi nhóm chọn giờ cũ hay giờ mới, không tự chốt giờ nào.
            opts = _join_options([_format_time_vi(t) for t in [resolved_time, *alt_times]])
            day_part = (
                f" ngày {resolved_date.day:02d}/{resolved_date.month:02d}" if resolved_date is not None else ""
            )
            question = f"Nhóm chọn họp lúc {opts}{day_part}?"
            evidence_set = set(evidence) | set(obj_evidence_ids)
            obj_evidence_ids = [m.id for m in messages if m.id in evidence_set]
        elif resolved_time is not None and resolved_date is not None:
            question = (
                f"Có thành viên phản đối mốc {_format_time_vi(resolved_time)} "
                f"ngày {resolved_date.day:02d}/{resolved_date.month:02d}, "
                "nhóm muốn chọn lại ngày giờ họp nào?"
            )
        else:
            question = "Có thành viên phản đối mốc đã chốt, nhóm muốn chọn lại ngày giờ họp nào?"
        result = AnalyzeResult(
            outcome=Outcome.needs_clarification,
            evidenceMessageIds=obj_evidence_ids,
            reminder=None,
            question=question,
        )
        validate_pair(request, result)
        return result

    # 3d. Nếu thiếu cả ngày lẫn giờ -> no_action; nếu thiếu đúng 1 trong 2 -> needs_clarification.
    if resolved_time is None and resolved_date is None:
        vague = [
            m for m in [*relevant_prior, confirmed_msg]
            if _VAGUE_WHEN_RE.search(m.text) and not _is_cancel_message(m)
        ]
        if vague:
            # Chỉ có buổi/ngày mơ hồ ("tối mai", "cuối tuần"): hỏi lại, tuyệt đối không tự bịa ngày giờ.
            result = AnalyzeResult(
                outcome=Outcome.needs_clarification,
                evidenceMessageIds=[m.id for m in messages if m.id in {*evidence, *(v.id for v in vague)}],
                reminder=None,
                question="Nhóm định họp vào ngày nào và lúc mấy giờ?",
            )
            validate_pair(request, result)
            return result
        return AnalyzeResult(
            outcome=Outcome.no_action,
            evidenceMessageIds=[],
            reminder=None,
            question=None,
        )

    loc_part = f" tại {location}" if location else ""
    if resolved_date is None and resolved_time is not None:
        result = AnalyzeResult(
            outcome=Outcome.needs_clarification,
            evidenceMessageIds=[m.id for m in messages if m.id in evidence],
            reminder=None,
            question=f"Nhóm định họp lúc {_format_time_vi(resolved_time)}{loc_part} vào ngày nào?",
        )
        validate_pair(request, result)
        return result

    if resolved_time is None and resolved_date is not None:
        result = AnalyzeResult(
            outcome=Outcome.needs_clarification,
            evidenceMessageIds=[m.id for m in messages if m.id in evidence],
            reminder=None,
            question=(
                f"Nhóm định họp ngày {resolved_date.day:02d}/{resolved_date.month:02d}"
                f"{loc_part} lúc mấy giờ?"
            ),
        )
        validate_pair(request, result)
        return result

    # Nhánh B: đủ ngày và giờ. Ghép thành thời điểm có múi giờ (aware datetime) rồi dựng lịch nhắc.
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

    # 5. Xác định tiêu đề.
    title = _infer_title(relevant_prior + [confirmed_msg])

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


def _apply_latest_state_guard(request: AnalyzeRequest, result: AnalyzeResult) -> AnalyzeResult:
    """Chốt chặn cho engine hybrid: diễn biến MỚI NHẤT của hội thoại thắng kết quả của mô hình.

    - Hủy/hoãn hẳn ở cuối hội thoại -> no_action (dù mô hình trả gì).
    - Mô hình trả scheduled nhưng cuối hội thoại là "chưa chốt/khoan đã/đừng tạo lịch" -> no_action.
    - Mô hình trả scheduled nhưng sau lời chốt có người phản đối/đổi giờ mà chưa ai xác nhận lại
      -> needs_clarification hỏi nhóm chọn giờ nào (không tự chốt giờ cũ hay giờ mới).
    Chỉ hạ cấp kết quả, không bao giờ tự nâng thành scheduled.
    """
    if result.outcome is Outcome.no_action:
        return result
    messages = request.messages
    if request.focusMessageId is not None:
        focus_idx = next(i for i, m in enumerate(messages) if m.id == request.focusMessageId)
        scoped = messages[: focus_idx + 1]
    else:
        scoped = messages

    confirmed_idx, has_negated, cancel_idx = _scan_confirmation(scoped)
    no_action = AnalyzeResult(outcome=Outcome.no_action, evidenceMessageIds=[], reminder=None, question=None)
    if confirmed_idx is None:
        if cancel_idx is not None:
            return no_action
        if has_negated and result.outcome is Outcome.scheduled:
            return no_action
        return result
    if result.outcome is not Outcome.scheduled or result.reminder is None:
        return result

    agreed = result.reminder.startsAt.astimezone(ZoneInfo(result.reminder.timezone))
    agreed_time, agreed_date = agreed.time().replace(tzinfo=None), agreed.date()
    post = [
        m for m in scoped[confirmed_idx + 1 :]
        if not _is_bot_trigger_message(m) and not _is_off_topic_message(m)
    ]
    objections = _find_objections(post, agreed_time, agreed_date)
    if not objections:
        return result

    # Các mốc đang tranh chấp: giờ được chốt gần nhất trước phản đối + các giờ đề xuất mới (+ giờ mô hình chọn).
    options: list[time] = []
    for msg in reversed(scoped[: confirmed_idx + 1]):
        if _is_bot_trigger_message(msg) or _is_off_topic_message(msg):
            continue
        prior = _extract_time(msg.text)
        if prior is not None:
            options.append(prior)
            break
    for t in [*(_extract_time(m.text) for m in objections), agreed_time]:
        if t is not None and t not in options:
            options.append(t)
    if len(options) >= 2:
        opts = _join_options([_format_time_vi(t) for t in options])
        question = f"Nhóm chọn họp lúc {opts} ngày {agreed_date:%d/%m}?"
    else:
        question = "Có thành viên phản đối mốc đã chốt, nhóm muốn chọn lại ngày giờ họp nào?"
    evidence_set = {*result.evidenceMessageIds, *(m.id for m in objections)}
    return AnalyzeResult(
        outcome=Outcome.needs_clarification,
        evidenceMessageIds=[m.id for m in messages if m.id in evidence_set],
        reminder=None,
        question=question,
    )


def analyze_conversation(request: AnalyzeRequest) -> AnalyzeResult:
    """Điểm vào chính phân tích hội thoại theo công tắc AI_ENGINE ('rule' | 'hybrid').

    - AI_ENGINE=rule (mặc định): chạy bộ luật tiếng Việt offline 100%.
    - AI_ENGINE=hybrid: chạy context_builder -> Ollama (qwen2.5:3b) -> validate_pair;
      nếu Ollama tắt, timeout, trả JSON sai hoặc lọt ID lạ thì tự động fallback về bộ luật.
    """
    if get_ai_engine() == "hybrid":
        try:
            # 1) Làm sạch hội thoại và đổi UUID thành mã ngắn M01..M50.
            context = build_context(request)
            # 2) Hỏi mô hình qua Ollama. Quá OLLAMA_TIMEOUT hoặc lỗi thì ném LLMClientError.
            result = analyze_with_ollama(request, context=context)
            # 3) Kiểm tra chéo như engine rule: ID căn cứ phải thuộc request.
            validate_pair(request, result)
            # 4) Chốt chặn diễn biến mới nhất: hủy/chưa chốt/đổi giờ chưa xác nhận thì hạ cấp kết quả.
            result = _apply_latest_state_guard(request, result)
            validate_pair(request, result)
            return result
        # Bắt MỌI lỗi (Ollama tắt, timeout, JSON sai, ID lạ...) để hệ thống vẫn trả được kết quả.
        except Exception as exc:  # noqa: BLE001
            # Phản hồi hỏng có thể chứa nội dung hội thoại. Chỉ ghi loại lỗi.
            logger.warning("Hybrid LLM fallback: %s", type(exc).__name__)

    # Engine mặc định và cũng là đường lui của hybrid: luôn chạy được, không cần mạng.
    return analyze_conversation_rule(request)
