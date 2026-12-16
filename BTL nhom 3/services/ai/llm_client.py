"""Client gọi Ollama local (qwen2.5:3b) theo chuẩn OpenAI-compatible Chat Completions.

Chỉ dùng thư viện chuẩn (`urllib.request`, `json`) để không thêm dependency mới vào `requirements.txt`.
Mọi đầu ra từ LLM đều phải:
1. Dịch ngược `evidenceShortIds` (`M01..M50`) sang UUID gốc qua `resolve_short_ids`.
2. Khởi tạo `AnalyzeResult` (Pydantic strict).
3. Vượt qua kiểm tra chéo `validate_pair(request, result)`.
Bất kỳ lỗi kết nối, timeout, JSON sai hoặc vi phạm schema/ID đều ném `LLMClientError`
để `analyzer.py` tự động fallback về bộ luật.

Vai trò SOA: đây là *adapter* nối AI Service với một dịch vụ bên ngoài là Ollama. Mọi chi tiết của Ollama
(URL, mô hình, định dạng OpenAI-compatible) bị giấu trong file này; phần còn lại của hệ thống chỉ thấy
`AnalyzeResult`. Thời gian chờ OLLAMA_TIMEOUT phải nhỏ hơn AI_TIMEOUT_SECONDS của Core khi bật hybrid
(60 < 75) để AI còn kịp trả kết quả dự phòng trước khi Core bỏ cuộc (timeout budget).
"""
from __future__ import annotations

import json
import os
import re
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Any, Optional
from zoneinfo import ZoneInfo

from pydantic import ValidationError

from context_builder import (
    _EXPLICIT_DATE_RE,
    _LEAD_RE,
    _TIME_AFTER_PERIOD_RE,
    _TIME_RE,
    BuiltContext,
    build_context,
    parse_vietnamese_date,
    resolve_short_ids,
)
from schemas import AnalyzeRequest, AnalyzeResult, Outcome, validate_pair

DEFAULT_OLLAMA_BASE_URL = "http://localhost:11434/v1"
DEFAULT_OLLAMA_MODEL = "qwen2.5:3b"
# Giây chờ Ollama. Phải nhỏ hơn AI_TIMEOUT_SECONDS của Core (75 khi hybrid), xem docs/12.
DEFAULT_OLLAMA_TIMEOUT = 60.0

_CODE_FENCE_RE = re.compile(r"^```(?:json)?\s*|\s*```$", re.IGNORECASE)

# Prompt hệ thống gửi cho mô hình: định nghĩa khuôn JSON, quy tắc từng outcome và 3 ví dụ mẫu.
# Mô hình chỉ được trích dẫn mã M01..M50 (evidenceShortIds), không được trả UUID.
SYSTEM_PROMPT = """Bạn là trợ lý trích xuất lịch họp từ chat nhóm tiếng Việt cho hệ thống SmartSchedule.
Chỉ trả về DUY NHẤT một JSON object hợp lệ (không giải thích, không markdown) theo đúng cấu trúc:
{
  "outcome": "scheduled" | "needs_clarification" | "no_action",
  "evidenceShortIds": ["M01"],
  "reminder": {
    "title": "Họp nhóm",
    "startsAt": "2026-12-08T20:00:00+07:00",
    "timezone": "Asia/Ho_Chi_Minh",
    "leadMinutes": null,
    "location": null
  },
  "question": null
}

Quy tắc bắt buộc:
1. Bỏ qua các tin nhắn thuần gọi bot (như "@ai xem giúp", "@ai kiểm tra giúp", "@ai tạo lịch") khi xác định ý định; KHÔNG chọn tin gọi bot làm lý do hỏi lại.
2. outcome = "scheduled": CHỈ khi có tin nhắn xác nhận/đồng thuận rõ ràng ("chốt", "ok", "đồng ý", "được") cho MỘT mốc NGÀY và GIỜ cụ thể, VÀ không có bất kỳ phản đối hay đề xuất đổi giờ/ngày mới nào sau lời chốt mà chưa được xác nhận lại.
   - "reminder" bắt buộc có đủ title, startsAt (ISO-8601 có offset múi giờ khớp timezone), timezone.
   - "question" phải là null.
   - "evidenceShortIds" chứa ít nhất 1 mã Mxx có thật làm căn cứ chốt lịch.
3. outcome = "needs_clarification": Khi một người đề xuất giờ/ngày A rồi người khác phản đối hoặc hỏi đổi sang giờ/ngày B (ví dụ: "khoan, 14h kẹt, chuyển sang 16h được không?") mà CHƯA có tin nhắn nào sau đó xác nhận đồng ý ("ok", "chốt", "được") -> BẮT BUỘC trả "needs_clarification" (tuyệt đối KHÔNG trả "scheduled"). Cũng trả "needs_clarification" khi đã chốt nhưng thiếu ngày hoặc thiếu giờ.
   - "reminder" phải là null.
   - "question" là câu hỏi tiếng Việt ngắn gọn hỏi lại nhóm.
   - "evidenceShortIds" chứa các mã Mxx nêu các mốc mâu thuẫn hoặc thiếu thông tin.
4. outcome = "no_action": Khi hội thoại chỉ tán gẫu, không có ý định lên lịch, HOẶC có câu phủ định tường minh (như "chưa chốt lịch họp đâu nhé", "không chốt") và không có 2 mốc giờ/ngày cụ thể nào đang mâu thuẫn -> BẮT BUỘC trả "no_action" với "evidenceShortIds": [], "reminder": null, "question": null.
5. evidenceShortIds CHỈ được dùng đúng các mã [M01], [M02]... xuất hiện trong hội thoại. Tuyệt đối KHÔNG bịa mã mới, KHÔNG trả UUID.
6. reminder.location: Trích xuất tên phòng họp, địa điểm cụ thể HOẶC nền tảng họp online (như "Zoom", "Google Meet", "Microsoft Teams") nếu hội thoại có nhắc; nếu không nhắc thì để null.
7. reminder.leadMinutes: Số phút nhắc trước (số nguyên >= 0, ví dụ "nhắc trước 15 phút" -> 15, "nhắc trước 1 giờ" -> 60); nếu không nêu rõ thì để null.
8. Tận dụng phần [gợi ý thời gian: ...] trong hội thoại để tính chính xác ngày/giờ tương đối theo đúng múi giờ của hội thoại.
9. DIỄN BIẾN MỚI NHẤT (cuối hội thoại) luôn thắng tin cũ. Nếu sau lời "chốt/ok" có tin rút lại ("chưa chốt", "chưa thống nhất", "khoan đã", "đừng tạo lịch vội") -> "no_action". Nếu có tin hủy/hoãn hẳn ("hủy kèo", "không họp nữa", "thôi mai nghỉ", "dẹp lịch") -> "no_action". Tuyệt đối không bám vào chữ "chốt" ở tin cũ.
10. Nếu sau lời chốt có người đổi giờ/ngày ("dời sang 9h tối được không?") mà CHƯA ai đồng ý giờ mới -> "needs_clarification" hỏi nhóm chọn giờ cũ hay mới; không tự chọn.
11. Chỉ dùng ngày/giờ XUẤT HIỆN trong hội thoại. Nếu chỉ có buổi mơ hồ ("tối mai", "cuối tuần") mà thiếu giờ hoặc thiếu ngày cụ thể -> "needs_clarification"; KHÔNG tự bịa giờ/ngày.
12. Bỏ qua mốc giờ của chuyện khác không phải họp nhóm (vd "mai 7h30 mình thi, tối mai 8h họp nhóm" -> giờ họp là 20:00, KHÔNG phải 07:30).

Ví dụ minh họa ngắn:
- Ví dụ 1 (scheduled):
  [M01]: Tối mai 8h họp qua Google Meet nhé, nhắc trước 15 phút [gợi ý thời gian: 2026-12-08T20:00:00+07:00]
  [M02]: Ok chốt tối mai 8h nhé
  [M03] (trigger): @ai tạo lịch giúp
  => {"outcome":"scheduled","evidenceShortIds":["M01","M02"],"reminder":{"title":"Họp nhóm","startsAt":"2026-12-08T20:00:00+07:00","timezone":"Asia/Ho_Chi_Minh","leadMinutes":15,"location":"Google Meet"},"question":null}

- Ví dụ 2 (needs_clarification - có đề xuất đổi giờ dạng câu hỏi, chưa ai xác nhận lại):
  [M01]: Chiều mai họp lúc 14h nhé? [gợi ý thời gian: 2026-12-08T14:00:00+07:00]
  [M02]: Khoan, 14h mình bận, chuyển sang 16h được không? [gợi ý thời gian: 2026-12-08T16:00:00+07:00]
  [M03] (trigger): @ai xem giúp nhóm
  => {"outcome":"needs_clarification","evidenceShortIds":["M01","M02"],"reminder":null,"question":"Nhóm chọn họp lúc 14h hay 16h chiều mai?"}

- Ví dụ 4 (no_action - đã chốt nhưng cuối hội thoại rút lại):
  [M01]: Mai 8h tối họp nha [gợi ý thời gian: 2026-12-08T20:00:00+07:00]
  [M02]: Ok chốt
  [M03]: Chưa chốt họp 8h ngày mai đâu @ai
  => {"outcome":"no_action","evidenceShortIds":[],"reminder":null,"question":null}

- Ví dụ 3 (no_action - tán gẫu hoặc phủ định chưa chốt, bỏ qua tin @ai):
  [M01]: Hôm nay trời mát quá
  [M02]: Tuần này chưa chốt lịch họp đâu nhé
  [M03] (trigger): @ai kiểm tra giúp
  => {"outcome":"no_action","evidenceShortIds":[],"reminder":null,"question":null}
"""


class LLMClientError(RuntimeError):
    """Lỗi khi gọi Ollama hoặc xác thực đầu ra LLM."""


@dataclass(frozen=True)
class OllamaConfig:
    """Cấu hình gọi Ollama, đọc từ biến môi trường OLLAMA_BASE_URL, OLLAMA_MODEL, OLLAMA_TIMEOUT."""
    base_url: str = DEFAULT_OLLAMA_BASE_URL
    model: str = DEFAULT_OLLAMA_MODEL
    timeout: float = DEFAULT_OLLAMA_TIMEOUT

    @classmethod
    def from_env(cls) -> "OllamaConfig":
        """Đọc cấu hình từ biến môi trường; giá trị thiếu hoặc không hợp lệ thì dùng mặc định."""
        base_url = os.getenv("OLLAMA_BASE_URL", DEFAULT_OLLAMA_BASE_URL).strip() or DEFAULT_OLLAMA_BASE_URL
        model = os.getenv("OLLAMA_MODEL", DEFAULT_OLLAMA_MODEL).strip() or DEFAULT_OLLAMA_MODEL
        raw_timeout = os.getenv("OLLAMA_TIMEOUT", str(DEFAULT_OLLAMA_TIMEOUT)).strip()
        try:
            timeout = float(raw_timeout)
            if timeout <= 0:
                timeout = DEFAULT_OLLAMA_TIMEOUT
        except ValueError:
            timeout = DEFAULT_OLLAMA_TIMEOUT
        return cls(base_url=base_url, model=model, timeout=timeout)


def _strip_json_fences(content: str) -> str:
    """Bỏ rào ```json ... ``` nếu mô hình lỡ bọc JSON trong khối mã."""
    cleaned = content.strip()
    if cleaned.startswith("```"):
        cleaned = _CODE_FENCE_RE.sub("", cleaned).strip()
    return cleaned


def _post_chat_completions(
    config: OllamaConfig,
    messages: list[dict[str, str]],
) -> dict[str, Any]:
    """Gửi POST /chat/completions tới Ollama và trả về JSON đã parse.
    Mọi lỗi (HTTP, mạng, timeout, JSON hỏng) đều đổi thành LLMClientError.
    """
    url = f"{config.base_url.rstrip('/')}/chat/completions"
    payload = {
        "model": config.model,
        "temperature": 0,  # 0: bớt ngẫu nhiên để kết quả ổn định hơn
        "response_format": {"type": "json_object"},  # yêu cầu mô hình trả JSON
        "messages": messages,
    }
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        # timeout ở đây là OLLAMA_TIMEOUT. Quá hạn sẽ ném lỗi và analyzer.py chuyển sang rule.
        with urllib.request.urlopen(req, timeout=config.timeout) as resp:
            raw_body = resp.read().decode("utf-8")
    except urllib.error.HTTPError as exc:
        raise LLMClientError(f"Ollama HTTP {exc.code}: {exc.reason}") from exc
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise LLMClientError(f"Không thể kết nối Ollama ({url}): {exc}") from exc

    try:
        parsed = json.loads(raw_body)
    except json.JSONDecodeError as exc:
        raise LLMClientError(f"Phản hồi HTTP từ Ollama không phải JSON hợp lệ: {exc}") from exc

    if not isinstance(parsed, dict):
        raise LLMClientError("Phản hồi từ Ollama không phải JSON object")
    return parsed


_ACTIVITY_NOISE_RE = re.compile(
    r"\b(thi|kiểm\s+tra|đi\s+học|có\s+lớp|đi\s+làm|khám\s+bệnh|đi\s+ngủ|bay|nộp\s+bài)\b",
    re.IGNORECASE,
)
_CLAUSE_SPLIT_RE = re.compile(r"[,;.!?\n]")


def _grounded_times_and_dates(context: BuiltContext) -> tuple[set[tuple[int, int]], set[tuple[int, int]], set]:
    """Gom giờ (giờ%12, phút), ngày (ngày, tháng) tường minh và ngày tương đối thật sự được nêu trong hội thoại.
    Mệnh đề chuyện đời thường ("mai 7h30 mình thi") không được tính là căn cứ cho lịch họp.
    """
    times: set[tuple[int, int]] = set()
    explicit_dates: set[tuple[int, int]] = set()
    relative_dates: set = set()
    for msg in context.messages:
        for clause in _CLAUSE_SPLIT_RE.split(_LEAD_RE.sub(" ", msg.normalized_text)):
            if _ACTIVITY_NOISE_RE.search(clause) and not re.search(r"\bhọp\b", clause, re.IGNORECASE):
                continue
            for m in _TIME_RE.finditer(clause):
                minute = m.group(2) or m.group(3)
                times.add((int(m.group(1)) % 12, int(minute) if minute else 0))
            for m in _TIME_AFTER_PERIOD_RE.finditer(clause):
                minute = m.group(3) or m.group(4)
                times.add((int(m.group(2)) % 12, int(minute) if minute else 0))
            for m in _EXPLICIT_DATE_RE.finditer(clause):
                explicit_dates.add((int(m.group(1)), int(m.group(2))))
            rel = parse_vietnamese_date(clause, context.reference_now)
            if rel is not None:
                relative_dates.add(rel)
    return times, explicit_dates, relative_dates


def _enforce_grounding(result: AnalyzeResult, context: BuiltContext) -> None:
    """Hậu kiểm chống bịa: lịch `scheduled` phải có giờ VÀ ngày thật sự xuất hiện trong hội thoại.

    Mô hình nhỏ hay tự điền "20:00" khi chỉ có "tối mai", hoặc lấy nhầm giờ của chuyện khác (đi thi).
    Vi phạm thì ném LLMClientError để analyzer.py rơi về bộ luật (hỏi lại thay vì tạo lịch bịa).
    """
    if result.outcome is not Outcome.scheduled or result.reminder is None:
        return
    starts = result.reminder.startsAt.astimezone(ZoneInfo(result.reminder.timezone))
    times, explicit_dates, relative_dates = _grounded_times_and_dates(context)
    if (starts.hour % 12, starts.minute) not in times:
        raise LLMClientError(f"Giờ {starts:%H:%M} không có căn cứ trong hội thoại")
    if (starts.day, starts.month) not in explicit_dates and starts.date() not in relative_dates:
        raise LLMClientError(f"Ngày {starts:%d/%m/%Y} không có căn cứ trong hội thoại")


def _parse_llm_payload(
    raw_content: str,
    request: AnalyzeRequest,
    context: BuiltContext,
) -> AnalyzeResult:
    """Biến chữ mô hình trả về thành AnalyzeResult hợp lệ, qua ba bước: parse JSON, đổi M01.. về UUID,
    dựng AnalyzeResult và validate_pair. Bất kỳ vi phạm nào cũng ném LLMClientError.
    """
    # Bước 1: bóc khung ```json nếu có, rồi parse JSON. Sai định dạng thì báo LLMClientError.
    cleaned = _strip_json_fences(raw_content)
    try:
        data = json.loads(cleaned)
    except json.JSONDecodeError as exc:
        raise LLMClientError(f"Nội dung LLM không phải JSON hợp lệ: {exc}") from exc

    if not isinstance(data, dict):
        raise LLMClientError("JSON đầu ra từ LLM phải là object")

    if "evidenceShortIds" not in data:
        raise LLMClientError("Thiếu trường evidenceShortIds trong đầu ra LLM")

    # Bước 2: dịch mã ngắn M01.. về UUID thật. Mã không tồn tại nghĩa là mô hình bịa, bị từ chối ngay.
    raw_short_ids = data.get("evidenceShortIds")
    if not isinstance(raw_short_ids, list):
        raise LLMClientError("evidenceShortIds phải là danh sách")

    try:
        evidence_uuids = resolve_short_ids(raw_short_ids, context.short_id_to_uuid)
    except ValueError as exc:
        raise LLMClientError(f"LLM trả mã tin nhắn không hợp lệ: {exc}") from exc

    outcome = data.get("outcome")
    reminder = data.get("reminder")
    question = data.get("question")

    if isinstance(question, str):
        question = question.strip() or None

    if isinstance(reminder, dict):
        reminder = dict(reminder)
        if not reminder.get("timezone"):
            reminder["timezone"] = request.timezone
        if isinstance(reminder.get("location"), str):
            reminder["location"] = reminder["location"].strip() or None
        if isinstance(reminder.get("title"), str):
            reminder["title"] = reminder["title"].strip()

    # Bước 3: dựng AnalyzeResult nghiêm ngặt rồi validate_pair. Sai khuôn hoặc ID lạ thì báo LLMClientError.
    try:
        result = AnalyzeResult(
            outcome=outcome,
            evidenceMessageIds=evidence_uuids,
            reminder=reminder,
            question=question,
        )
        validate_pair(request, result)
    except (ValidationError, ValueError) as exc:
        raise LLMClientError(f"Đầu ra LLM không khớp AnalyzeResult/validate_pair: {exc}") from exc

    _enforce_grounding(result, context)

    return result


def analyze_with_ollama(
    request: AnalyzeRequest,
    context: Optional[BuiltContext] = None,
    config: Optional[OllamaConfig] = None,
) -> AnalyzeResult:
    """Phân tích hội thoại bằng Ollama local và kiểm tra chặt đầu ra theo `AnalyzeResult`."""
    ctx = context or build_context(request)
    cfg = config or OllamaConfig.from_env()

    user_prompt = (
        f"{ctx.prompt_text}\n\n"
        f"Hãy phân tích hội thoại trên và trả về đúng JSON theo quy tắc (múi giờ mặc định: {request.timezone})."
    )
    # Gửi hai tin: system (luật) và user (hội thoại đã làm sạch). Lỗi mạng/timeout/HTTP đều thành LLMClientError.
    response_json = _post_chat_completions(
        cfg,
        messages=[
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": user_prompt},
        ],
    )

    try:
        choices = response_json["choices"]
        raw_content = choices[0]["message"]["content"]
    except (KeyError, IndexError, TypeError) as exc:
        raise LLMClientError(f"Cấu trúc choices từ Ollama không hợp lệ: {exc}") from exc

    if not isinstance(raw_content, str) or not raw_content.strip():
        raise LLMClientError("Ollama trả về content rỗng")

    return _parse_llm_payload(raw_content, request, ctx)
