"""Tiền xử lý ngữ cảnh hội thoại tiếng Việt cho luồng Hybrid LLM (Pha 2 - Bước 2.1).

Nhiệm vụ chính:
1. Giới hạn phạm vi theo `focusMessageId` (nếu có) và đánh dấu mạch reply (`replyToId` nếu có).
2. Lọc nhiễu chat nhóm ngoài lề/tán gẫu nhưng giữ các tin ngắn mang ý chốt, đồng thuận hoặc phản đối.
3. Chuẩn hóa teencode phổ biến và giải nghĩa ngày/giờ tương đối tiếng Việt dựa trên mốc tham chiếu.
4. Gộp tin nhắn liên tiếp cùng ngữ cảnh (an toàn kể cả khi `ConversationMessage` chưa có `senderName`).
5. Ánh xạ UUID -> Short-ID (`M01`..`M50`) kèm hàm dịch ngược `resolve_short_ids` để chặn LLM bịa UUID.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from typing import Mapping, Optional, Sequence
from uuid import UUID
from zoneinfo import ZoneInfo

from schemas import AnalyzeRequest, ConversationMessage

MAX_SHORT_IDS = 50

# Từ khóa ngắn mang ý chốt / đồng thuận / phản đối -> LUÔN giữ lại, không được lọc như nhiễu.
_KEEP_DECISION_RE = re.compile(
    r"\b("
    r"ok|oke|okay|okie|uk|uh|ừ|ờ|chốt|thống\s+nhất|nhất\s+trí|quyết\s+định|"
    r"đồng\s+ý|được|đc|dc|ổn|xong|nhất\s+trí|vậy\s+nhé|vậy\s+nha|cứ\s+thế|cứ\s+vậy|"
    r"khoan|khoan\s+đã|kẹt|bận|hủy|huỷ|dời|lùi|đổi|chuyển|trễ|muộn|sớm|"
    r"không\s+được|ko\s+được|ko\s+đc|k\s+được|k\s+đc|chưa\s+chốt|không\s+chốt|"
    r"chưa\s+ổn|không\s+ổn|không\s+kịp|ko\s+kịp|không\s+tiện|ko\s+tiện"
    r")\b",
    re.IGNORECASE,
)

# Từ khóa liên quan đến lịch họp, thời gian, địa điểm, nhắc lịch.
_SCHEDULE_SIGNAL_RE = re.compile(
    r"(\d{1,2}\s*(?:h|giờ|:)\s*\d{0,2}|\d{1,2}[/-]\d{1,2}|"
    r"\b(?:họp|lịch|nhắc|phòng|zoom|meet|google\s*meet|gg\s*meet|gmeet|teams|"
    r"ms\s*teams|online|offline|link|địa\s+điểm|deadline|báo\s+cáo|demo|review|"
    r"thuyết\s+trình|hẹn|mai|hôm\s+nay|ngày\s+kia|mốt|tuần\s+(?:này|sau|tới)|"
    r"thứ\s*[2-7]|t[2-7]|chủ\s+nhật|cn|sáng|trưa|chiều|tối|đêm|phút|tiếng)\b)",
    re.IGNORECASE,
)

# Tin tán gẫu/cảm thán thuần túy (chỉ lọc khi không có tín hiệu quyết định hay lịch).
_PURE_CHITCHAT_RE = re.compile(
    r"^[\s.,!?~…❤️😂🤣😅😊👍👌🙏🔥🎉😭😎]+$|"
    r"^(?:ha+ha+|hi+hi+|he+he+|k+k+|lo+l+|lmao|ừm|à|ồ|ủa|ơ|ê|ơi|alo+|"
    r"hi+|hello+|hey+|chào(?:\s+(?:mọi\s+người|cả\s+nhà|anh\s+em|mn|mng))?|"
    r"chúc\s+(?:ngủ\s+ngon|buổi\s+sáng|mọi\s+người)|good\s+(?:morning|night)|"
    r"cảm\s+ơn(?:\s+nhiều|\s+ạ|\s+nhé|\s+nha)?|thanks?|tks|ty)[\s.,!?~…]*$",
    re.IGNORECASE,
)

# Dấu hiệu tin ngoài lề.
_OFF_TOPIC_MARKER_RE = re.compile(
    r"\b(ngoài\s+lề|tiện\s+thể|lạc\s+đề|chuyện\s+ngoài)\b",
    re.IGNORECASE,
)
_OFF_TOPIC_CASUAL_RE = re.compile(
    r"\b(đi\s+ăn|ăn\s+trưa|ăn\s+tối|liên\s+hoan|nhậu|uống\s+nước|cà\s+phê|cafe|"
    r"trà\s+sữa|chơi\s+game|đá\s+bóng|xem\s+phim)\b",
    re.IGNORECASE,
)

# Các mẫu nhận diện teencode phổ biến trong chat nhóm tiếng Việt.
_TEENCODE_REPLACEMENTS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\b(?:gg\s*meet|gmeet)\b", re.IGNORECASE), "Google Meet"),
    (re.compile(r"\b(?:ms\s*teams)\b", re.IGNORECASE), "Microsoft Teams"),
    (re.compile(r"\b(?:mng|mn)\b", re.IGNORECASE), "mọi người"),
    (re.compile(r"\b(?:hnay|hôm\s*nay|hum\s*nay)\b", re.IGNORECASE), "hôm nay"),
    (re.compile(r"\b(?:hqua|hum\s*qua)\b", re.IGNORECASE), "hôm qua"),
    (re.compile(r"\b(?:t2)\b", re.IGNORECASE), "thứ 2"),
    (re.compile(r"\b(?:t3)\b", re.IGNORECASE), "thứ 3"),
    (re.compile(r"\b(?:t4)\b", re.IGNORECASE), "thứ 4"),
    (re.compile(r"\b(?:t5)\b", re.IGNORECASE), "thứ 5"),
    (re.compile(r"\b(?:t6)\b", re.IGNORECASE), "thứ 6"),
    (re.compile(r"\b(?:t7)\b", re.IGNORECASE), "thứ 7"),
    (re.compile(r"\b(?:cn)\b", re.IGNORECASE), "chủ nhật"),
    (re.compile(r"\b(?:ko|khong)\b", re.IGNORECASE), "không"),
    (
        re.compile(
            r"\bk\s+(được|dc|đc|họp|đi|kịp|ổn|tiện|rảnh|chốt|tham\s+gia)\b",
            re.IGNORECASE,
        ),
        r"không \1",
    ),
    (re.compile(r"\b(?:đc|dc)\b", re.IGNORECASE), "được"),
    (re.compile(r"\b(?:trc)\b", re.IGNORECASE), "trước"),
    (re.compile(r"(?<=\d)\s*ph\b", re.IGNORECASE), " phút"),
    (re.compile(r"\b(?:okie|oke|okay)\b", re.IGNORECASE), "ok"),
)

# Nhận diện cụm nhắc trước để không bắt nhầm thành giờ họp.
_LEAD_RE = re.compile(
    r"nhắc(?:\s+lịch)?\s+trước\s+(\d+)\s*(phút|p|giờ|tiếng|h)\b",
    re.IGNORECASE,
)

# Nhận diện giờ kiểu Việt Nam (kèm buổi đứng sau hoặc đứng trước).
_TIME_AFTER_PERIOD_RE = re.compile(
    r"\b(sáng|trưa|chiều|tối|đêm)(?:\s+(?:hôm\s+nay|nay|mai|ngày\s+mai|ngày\s+kia|mốt|thứ\s*[2-7]|chủ\s+nhật))?"
    r"\s+(?:lúc\s+)?(\d{1,2})(?:\s*(?:h|giờ)\s*(\d{1,2})?|:(\d{2}))(?!\d)",
    re.IGNORECASE,
)
_TIME_RE = re.compile(
    r"(?<!\d)(\d{1,2})(?:\s*(?:h|giờ)\s*(\d{1,2})?|:(\d{2}))"
    r"(?:\s*(sáng|trưa|chiều|tối|đêm))?(?!\d)",
    re.IGNORECASE,
)

# Nhận diện ngày tường minh dd/mm(/yyyy) hoặc dd-mm(-yyyy).
_EXPLICIT_DATE_RE = re.compile(
    r"(?<!\d)(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}))?(?!\d)"
)

# Nhận diện ngày tương đối tiếng Việt.
_REL_TODAY_RE = re.compile(r"\b(hôm\s+nay|tối\s+nay|chiều\s+nay|sáng\s+nay|trưa\s+nay)\b", re.IGNORECASE)
_REL_TOMORROW_RE = re.compile(r"\b(ngày\s+mai|sáng\s+mai|trưa\s+mai|chiều\s+mai|tối\s+mai|đêm\s+mai|mai)\b", re.IGNORECASE)
_REL_DAY_AFTER_RE = re.compile(r"\b(ngày\s+kia|ngày\s+mốt|mốt)\b", re.IGNORECASE)
_REL_WEEKDAY_RE = re.compile(
    r"\b(?:(thứ)\s*([2-7])|(chủ\s+nhật))(?:\s+(tuần\s+(?:này|sau|tới)))?\b",
    re.IGNORECASE,
)

# Dấu hiệu không nên gộp tin với tin ngay trước (chuyển lượt chốt/phản đối/bot trigger).
_TURN_BOUNDARY_RE = re.compile(
    r"^\s*(?:@ai\b|chốt\b|ok\b|đồng\s+ý\b|nhất\s+trí\b|khoan\b|kẹt\b|bận\b|"
    r"không\s+được\b|chưa\s+chốt\b|không\s+chốt\b)",
    re.IGNORECASE,
)

_SHORT_ID_RE = re.compile(r"^M(\d{2})$", re.IGNORECASE)


@dataclass(frozen=True)
class NormalizedMessage:
    short_id: str
    uuid: UUID
    seq: int
    original_text: str
    normalized_text: str
    sender_name: Optional[str] = None
    reply_to_short_id: Optional[str] = None
    is_trigger: bool = False
    is_focus: bool = False
    resolved_date: Optional[date] = None
    resolved_time: Optional[time] = None


@dataclass(frozen=True)
class MergedTurn:
    short_ids: tuple[str, ...]
    uuids: tuple[UUID, ...]
    text: str
    sender_name: Optional[str] = None
    reply_to_short_id: Optional[str] = None
    is_trigger: bool = False
    is_focus: bool = False
    time_hints: tuple[str, ...] = ()


@dataclass(frozen=True)
class BuiltContext:
    timezone: str
    reference_now: datetime
    messages: tuple[NormalizedMessage, ...]
    turns: tuple[MergedTurn, ...]
    short_id_to_uuid: dict[str, UUID] = field(default_factory=dict)
    uuid_to_short_id: dict[UUID, str] = field(default_factory=dict)
    dropped_message_ids: tuple[UUID, ...] = ()
    prompt_text: str = ""


def normalize_teencode(text: str) -> str:
    """Chuẩn hóa teencode phổ biến tiếng Việt nhưng giữ nguyên nghĩa gốc."""
    result = text.strip()
    for pattern, replacement in _TEENCODE_REPLACEMENTS:
        result = pattern.sub(replacement, result)
    result = re.sub(r"\s+", " ", result).strip()
    return result


def is_noise_message(
    msg: ConversationMessage,
    *,
    is_trigger: bool = False,
    is_focus: bool = False,
) -> bool:
    """Xác định tin nhắn nhiễu/tán gẫu ngoài lề có thể bỏ qua.

    Luôn giữ lại:
    - Tin trigger (`triggerMessageId`) và tin focus (`focusMessageId`).
    - Tin ngắn mang ý chốt, đồng thuận hoặc phản đối ("ok", "chốt", "khoan", "không được"...).
    - Tin có tín hiệu thời gian/ngày/địa điểm/lịch họp (trừ khi mang dấu hiệu ngoài lề rõ ràng).
    """
    if is_trigger or is_focus:
        return False

    normalized = normalize_teencode(msg.text)
    if not normalized:
        return True

    # Tin ngoài lề tường minh hoặc rủ ăn uống không nhắc lịch họp -> lọc bỏ.
    if _OFF_TOPIC_MARKER_RE.search(normalized):
        return True
    if _OFF_TOPIC_CASUAL_RE.search(normalized) and "họp" not in normalized.lower():
        return True

    # Luôn giữ các tin mang ý chốt, đồng thuận hoặc phản đối (kể cả rất ngắn như "ok", "chốt", "khoan").
    if _KEEP_DECISION_RE.search(normalized):
        return False

    # Giữ tin có tín hiệu lịch họp/thời gian/địa điểm.
    if _SCHEDULE_SIGNAL_RE.search(normalized):
        return False

    # Lọc các tin tán gẫu/cảm thán thuần túy.
    if _PURE_CHITCHAT_RE.match(normalized):
        return True

    return False


def _apply_period(hour: int, period: str) -> int:
    p = period.lower()
    if p in {"chiều", "tối", "đêm"} and 1 <= hour <= 11:
        return hour + 12
    if p == "trưa" and 1 <= hour <= 3:
        return hour + 12
    return hour


def parse_vietnamese_time(text: str) -> Optional[time]:
    """Trích xuất mốc giờ chuẩn 24h từ văn bản tiếng Việt (đã chuẩn hóa hoặc gốc)."""
    cleaned = _LEAD_RE.sub(" ", text)

    # Ưu tiên mẫu có buổi đứng trước: "tối mai 8h", "sáng 9h30", "chiều lúc 2h".
    before_matches = list(_TIME_AFTER_PERIOD_RE.finditer(cleaned))
    after_matches = list(_TIME_RE.finditer(cleaned))

    if before_matches:
        m = before_matches[-1]
        period = m.group(1) or ""
        hour = _apply_period(int(m.group(2)), period)
        minute_str = m.group(3) or m.group(4)
        minute = int(minute_str) if minute_str is not None else 0
        if 0 <= hour <= 23 and 0 <= minute <= 59:
            return time(hour=hour, minute=minute)

    if after_matches:
        m = after_matches[-1]
        hour = int(m.group(1))
        minute_str = m.group(2) or m.group(3)
        minute = int(minute_str) if minute_str is not None else 0
        period = m.group(4) or ""
        if period:
            hour = _apply_period(hour, period)
        else:
            # Nếu buổi xuất hiện ngay trước cụm giờ ở đầu câu (vd "tối nay 8h" không khớp regex 1).
            prefix = cleaned[: m.start()].lower()
            if re.search(r"\b(tối|chiều|đêm)\b", prefix) and 1 <= hour <= 11:
                hour += 12
        if 0 <= hour <= 23 and 0 <= minute <= 59:
            return time(hour=hour, minute=minute)

    return None


def _resolve_weekday(ref_date: date, target_weekday: int, modifier: Optional[str]) -> date:
    """Tính ngày tương ứng với thứ trong tuần (Monday=0 .. Sunday=6)."""
    mod = (modifier or "").lower().strip()
    start_of_this_week = ref_date - timedelta(days=ref_date.weekday())

    if "sau" in mod or "tới" in mod:
        return start_of_this_week + timedelta(days=7 + target_weekday)
    if "này" in mod:
        return start_of_this_week + timedelta(days=target_weekday)

    # Không có "tuần này/sau": lấy ngày gần nhất trong tương lai (hoặc hôm nay nếu trùng).
    delta = (target_weekday - ref_date.weekday()) % 7
    if delta == 0:
        delta = 7
    return ref_date + timedelta(days=delta)


def parse_vietnamese_date(text: str, reference_now: datetime) -> Optional[date]:
    """Giải nghĩa ngày tường minh hoặc ngày tương đối tiếng Việt dựa trên `reference_now`."""
    ref_date = reference_now.date()

    # 1. Ngày tường minh dd/mm(/yyyy)
    explicit = list(_EXPLICIT_DATE_RE.finditer(text))
    if explicit:
        m = explicit[-1]
        day = int(m.group(1))
        month = int(m.group(2))
        year = int(m.group(3)) if m.group(3) else ref_date.year
        try:
            return date(year, month, day)
        except ValueError:
            return None

    # 2. Ngày tương đối ngắn: hôm nay / mai / ngày kia
    if _REL_DAY_AFTER_RE.search(text):
        return ref_date + timedelta(days=2)
    if _REL_TOMORROW_RE.search(text):
        return ref_date + timedelta(days=1)
    if _REL_TODAY_RE.search(text):
        return ref_date

    # 3. Thứ trong tuần (thứ 2..7, chủ nhật) + tuần này / tuần sau / tuần tới
    weekday_matches = list(_REL_WEEKDAY_RE.finditer(text))
    if weekday_matches:
        m = weekday_matches[-1]
        if m.group(3):  # chủ nhật
            target_wd = 6
        else:
            # Thứ 2 -> Monday (0), ..., Thứ 7 -> Saturday (5)
            target_wd = int(m.group(2)) - 2
        return _resolve_weekday(ref_date, target_wd, m.group(4))

    return None


def _should_merge_consecutive(prev: NormalizedMessage, curr: NormalizedMessage) -> bool:
    """Quyết định có gộp 2 tin liên tiếp cùng ngữ cảnh hay không."""
    if prev.is_trigger or curr.is_trigger:
        return False
    if curr.reply_to_short_id is not None and curr.reply_to_short_id != prev.short_id:
        return False

    # Nếu có senderName: chỉ gộp khi cùng người gửi và không bắt đầu bằng lệnh/ngắt lượt.
    if prev.sender_name is not None or curr.sender_name is not None:
        if prev.sender_name != curr.sender_name:
            return False
        if _TURN_BOUNDARY_RE.search(curr.normalized_text):
            return False
        return True

    # Khi chưa có senderName (hợp đồng hiện tại): chỉ gộp thận trọng khi liền seq,
    # tin sau không mở đầu lượt chốt/phản đối, không có xung đột giờ/ngày với tin trước,
    # và tin sau là mảnh bổ sung ngắn (vd: bổ sung địa điểm, link họp, nhắc trước).
    if curr.seq != prev.seq + 1:
        return False
    if _TURN_BOUNDARY_RE.search(curr.normalized_text):
        return False
    if prev.resolved_time is not None and curr.resolved_time is not None:
        return False
    if prev.resolved_date is not None and curr.resolved_date is not None:
        return False
    if _KEEP_DECISION_RE.search(prev.normalized_text) and _KEEP_DECISION_RE.search(curr.normalized_text):
        return False

    # Chỉ gộp nếu tin sau bổ sung chi tiết ngắn (<= 60 ký tự) như địa điểm/nhắc trước/thời gian còn thiếu.
    is_detail_addon = bool(
        re.search(
            r"\b(phòng|tại|địa\s+điểm|zoom|google\s+meet|teams|online|link|nhắc(?:\s+lịch)?\s+trước)\b",
            curr.normalized_text,
            re.IGNORECASE,
        )
    )
    return len(curr.normalized_text) <= 60 and is_detail_addon


def _format_time_hint(msg: NormalizedMessage, tz: ZoneInfo) -> Optional[str]:
    if msg.resolved_date is not None and msg.resolved_time is not None:
        dt = datetime.combine(msg.resolved_date, msg.resolved_time, tzinfo=tz)
        return dt.isoformat()
    if msg.resolved_date is not None:
        return f"ngày {msg.resolved_date.isoformat()}"
    if msg.resolved_time is not None:
        return f"giờ {msg.resolved_time.strftime('%H:%M')}"
    return None


def resolve_short_ids(
    short_ids: Sequence[str],
    short_id_to_uuid: Mapping[str, UUID],
) -> list[UUID]:
    """Dịch ngược danh sách mã ngắn (`M01..M50`) về đúng danh sách UUID gốc.

    Ném `ValueError` ngay nếu phát hiện mã không hợp lệ hoặc không tồn tại trong bảng ánh xạ
    (chặn LLM bịa ID).
    """
    resolved: list[UUID] = []
    seen: set[UUID] = set()
    for raw in short_ids:
        if not isinstance(raw, str):
            raise ValueError(f"Short-ID không hợp lệ: {raw!r}")
        key = raw.strip().upper()
        if not _SHORT_ID_RE.match(key) or key not in short_id_to_uuid:
            raise ValueError(f"Short-ID không tồn tại trong ngữ cảnh: {raw!r}")
        uid = short_id_to_uuid[key]
        if uid not in seen:
            seen.add(uid)
            resolved.append(uid)
    return resolved


def build_context(
    request: AnalyzeRequest,
    reference_now: Optional[datetime] = None,
) -> BuiltContext:
    """Xây dựng ngữ cảnh gọn, sạch và giàu gợi ý thời gian cho LLM."""
    tz = ZoneInfo(request.timezone)
    if reference_now is None:
        ref_now = datetime.now(tz)
    elif reference_now.tzinfo is None:
        ref_now = reference_now.replace(tzinfo=tz)
    else:
        ref_now = reference_now.astimezone(tz)

    # 1. Cắt phạm vi theo focusMessageId nếu có.
    messages = list(request.messages)
    if request.focusMessageId is not None:
        focus_idx = next(i for i, m in enumerate(messages) if m.id == request.focusMessageId)
        scoped = messages[: focus_idx + 1]
    else:
        scoped = messages

    # 2. Lọc nhiễu chat nhóm nhưng giữ tin trigger, focus và các từ chốt/đồng thuận/phản đối.
    kept: list[ConversationMessage] = []
    dropped_ids: list[UUID] = []
    for msg in scoped:
        is_trigger = msg.id == request.triggerMessageId
        is_focus = request.focusMessageId is not None and msg.id == request.focusMessageId
        if is_noise_message(msg, is_trigger=is_trigger, is_focus=is_focus):
            dropped_ids.append(msg.id)
            continue
        kept.append(msg)

    # Đảm bảo không vượt quá 50 tin (M01..M50), giữ các tin gần nhất + trigger/focus nếu cần.
    if len(kept) > MAX_SHORT_IDS:
        must_keep = {request.triggerMessageId}
        if request.focusMessageId is not None:
            must_keep.add(request.focusMessageId)
        tail = kept[-MAX_SHORT_IDS:]
        tail_ids = {m.id for m in tail}
        missing = [m for m in kept[:-MAX_SHORT_IDS] if m.id in must_keep and m.id not in tail_ids]
        if missing:
            kept = (missing + tail[len(missing) :])[:MAX_SHORT_IDS]
        else:
            kept = tail

    # 3. Ánh xạ UUID <-> Short-ID (M01..M50).
    short_id_to_uuid: dict[str, UUID] = {}
    uuid_to_short_id: dict[UUID, str] = {}
    for idx, msg in enumerate(kept, start=1):
        sid = f"M{idx:02d}"
        short_id_to_uuid[sid] = msg.id
        uuid_to_short_id[msg.id] = sid

    # 4. Chuẩn hóa từng tin + giải nghĩa ngày giờ tương đối + giữ mạch reply (nếu có).
    normalized_msgs: list[NormalizedMessage] = []
    for msg in kept:
        sid = uuid_to_short_id[msg.id]
        norm_text = normalize_teencode(msg.text)
        sender_name = getattr(msg, "senderName", None)
        reply_to_uuid = getattr(msg, "replyToId", None)
        reply_to_sid = uuid_to_short_id.get(reply_to_uuid) if reply_to_uuid is not None else None
        resolved_date = parse_vietnamese_date(norm_text, ref_now)
        resolved_time = parse_vietnamese_time(norm_text)

        normalized_msgs.append(
            NormalizedMessage(
                short_id=sid,
                uuid=msg.id,
                seq=msg.seq,
                original_text=msg.text,
                normalized_text=norm_text,
                sender_name=sender_name,
                reply_to_short_id=reply_to_sid,
                is_trigger=(msg.id == request.triggerMessageId),
                is_focus=(request.focusMessageId is not None and msg.id == request.focusMessageId),
                resolved_date=resolved_date,
                resolved_time=resolved_time,
            )
        )

    # 5. Gộp tin liên tiếp cùng ngữ cảnh.
    merged_turns: list[MergedTurn] = []
    for nm in normalized_msgs:
        hint = _format_time_hint(nm, tz)
        if merged_turns and _should_merge_consecutive(
            # Tin ngay trước trong danh sách đã chuẩn hóa
            normalized_msgs[normalized_msgs.index(nm) - 1],
            nm,
        ):
            prev_turn = merged_turns[-1]
            new_hints = prev_turn.time_hints + ((hint,) if hint else ())
            merged_turns[-1] = MergedTurn(
                short_ids=prev_turn.short_ids + (nm.short_id,),
                uuids=prev_turn.uuids + (nm.uuid,),
                text=f"{prev_turn.text} | {nm.normalized_text}",
                sender_name=prev_turn.sender_name or nm.sender_name,
                reply_to_short_id=prev_turn.reply_to_short_id or nm.reply_to_short_id,
                is_trigger=prev_turn.is_trigger or nm.is_trigger,
                is_focus=prev_turn.is_focus or nm.is_focus,
                time_hints=new_hints,
            )
        else:
            merged_turns.append(
                MergedTurn(
                    short_ids=(nm.short_id,),
                    uuids=(nm.uuid,),
                    text=nm.normalized_text,
                    sender_name=nm.sender_name,
                    reply_to_short_id=nm.reply_to_short_id,
                    is_trigger=nm.is_trigger,
                    is_focus=nm.is_focus,
                    time_hints=(hint,) if hint else (),
                )
            )

    # 6. Định dạng chuỗi ngữ cảnh đưa vào prompt LLM.
    weekday_vi = [
        "Thứ 2",
        "Thứ 3",
        "Thứ 4",
        "Thứ 5",
        "Thứ 6",
        "Thứ 7",
        "Chủ nhật",
    ][ref_now.weekday()]
    lines: list[str] = [
        f"Mốc thời gian hiện tại: {ref_now.isoformat()} ({weekday_vi}), múi giờ: {request.timezone}",
        "Hội thoại đã chuẩn hóa:",
    ]
    for turn in merged_turns:
        id_label = ",".join(turn.short_ids)
        tags: list[str] = []
        if turn.sender_name:
            tags.append(turn.sender_name)
        if turn.reply_to_short_id:
            tags.append(f"reply {turn.reply_to_short_id}")
        if turn.is_focus:
            tags.append("focus")
        if turn.is_trigger:
            tags.append("trigger")
        tag_str = f" ({', '.join(tags)})" if tags else ""
        hint_str = f" [gợi ý thời gian: {'; '.join(turn.time_hints)}]" if turn.time_hints else ""
        lines.append(f"[{id_label}]{tag_str}: {turn.text}{hint_str}")

    return BuiltContext(
        timezone=request.timezone,
        reference_now=ref_now,
        messages=tuple(normalized_msgs),
        turns=tuple(merged_turns),
        short_id_to_uuid=short_id_to_uuid,
        uuid_to_short_id=uuid_to_short_id,
        dropped_message_ids=tuple(dropped_ids),
        prompt_text="\n".join(lines),
    )
