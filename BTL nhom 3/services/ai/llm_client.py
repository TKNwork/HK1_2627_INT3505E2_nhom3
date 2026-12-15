"""Client gọi Ollama local (qwen2.5:3b) theo chuẩn OpenAI-compatible Chat Completions.

Chỉ dùng thư viện chuẩn (`urllib.request`, `json`) để không thêm dependency mới vào `requirements.txt`.
Mọi đầu ra từ LLM đều phải:
1. Dịch ngược `evidenceShortIds` (`M01..M50`) sang UUID gốc qua `resolve_short_ids`.
2. Khởi tạo `AnalyzeResult` (Pydantic strict).
3. Vượt qua kiểm tra chéo `validate_pair(request, result)`.
Bất kỳ lỗi kết nối, timeout, JSON sai hoặc vi phạm schema/ID đều ném `LLMClientError`
để `analyzer.py` tự động fallback về bộ luật.
"""
from __future__ import annotations

import json
import os
import re
import urllib.error
import unicodedata
import urllib.request
from dataclasses import dataclass
from typing import Any, Optional

from pydantic import ValidationError

from context_builder import BuiltContext, build_context, normalize_teencode, resolve_short_ids
from schemas import AnalyzeRequest, AnalyzeResult, validate_pair

DEFAULT_OLLAMA_BASE_URL = "http://localhost:11434/v1"
DEFAULT_OLLAMA_MODEL = "qwen2.5:3b"
DEFAULT_OLLAMA_TIMEOUT = 60.0

_CODE_FENCE_RE = re.compile(r"^```(?:json)?\s*|\s*```$", re.IGNORECASE)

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
    base_url: str = DEFAULT_OLLAMA_BASE_URL
    model: str = DEFAULT_OLLAMA_MODEL
    timeout: float = DEFAULT_OLLAMA_TIMEOUT

    @classmethod
    def from_env(cls) -> "OllamaConfig":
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
    cleaned = content.strip()
    if cleaned.startswith("```"):
        cleaned = _CODE_FENCE_RE.sub("", cleaned).strip()
    return cleaned


def _post_chat_completions(
    config: OllamaConfig,
    messages: list[dict[str, str]],
) -> dict[str, Any]:
    url = f"{config.base_url.rstrip('/')}/chat/completions"
    payload = {
        "model": config.model,
        "temperature": 0,
        "response_format": {"type": "json_object"},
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


# --- Lớp hậu kiểm chống bịa ngày/giờ (grounding guardrail) -------------------------------------
# So khớp trên văn bản đã bỏ dấu để vẫn đúng với chat không dấu ("toi nay 8h30", "thu 6").
_LEAD_PHRASE_RE = re.compile(r"nhac(?:\s+lich)?\s+(?:truoc|trc)\s+\d+\s*(?:phut|ph|p|gio|tieng|h)?\b", re.IGNORECASE)
_LEAD_PHRASE_ACCENT_RE = re.compile(
    r"nhắc(?:\s+lịch)?\s+(?:trước|trc)\s+\d+\s*(?:phút|ph|p|giờ|tiếng|h)?\b", re.IGNORECASE
)
_BOT_CALL_RE = re.compile(r"@ai\b", re.IGNORECASE)
_CONCRETE_DATE_RE = re.compile(
    r"(?<!\d)\d{1,2}\s*[/-]\s*\d{1,2}(?!\d)"  # dd/mm, dd-mm (kể cả có năm)
    r"|\b(?:hom\s+nay|ngay\s+mai|ngay\s+kia|ngay\s+mot|mai|(?:sang|trua|chieu|toi|dem)\s+nay)\b"
    r"|\bmốt\b"
    r"|\b(?:thu\s*[2-7]|chu\s+nhat|t[2-7]|cn)\b",
    re.IGNORECASE,
)
_CONCRETE_TIME_RE = re.compile(
    r"(?<!\d)\d{1,2}\s*(?:h|gio)\s*\d{0,2}(?!\d)|(?<!\d)\d{1,2}:\d{2}(?!\d)|\b\d{1,2}\s*(?:h|gio)\s+ruoi\b",
    re.IGNORECASE,
)


def _strip_accents(text: str) -> str:
    text = text.replace("đ", "d").replace("Đ", "D")
    return "".join(c for c in unicodedata.normalize("NFD", text) if unicodedata.category(c) != "Mn")


def _grounding_text(request: AnalyzeRequest) -> str:
    """Văn bản gốc để kiểm chứng: chuẩn hóa teencode, bỏ tin gọi @ai, bỏ cụm 'nhắc trước ...'."""
    parts: list[str] = []
    for msg in request.messages:
        if _BOT_CALL_RE.search(msg.text):
            continue
        parts.append(_LEAD_PHRASE_RE.sub(" ", _strip_accents(normalize_teencode(msg.text))))
        # Giữ thêm bản còn dấu để nhận "mốt" (không dấu "mot" trùng "một").
        parts.append(_LEAD_PHRASE_ACCENT_RE.sub(" ", normalize_teencode(msg.text)))
    return "\n".join(parts)


def _enforce_grounding(request: AnalyzeRequest, result: AnalyzeResult) -> AnalyzeResult:
    """Chỉ áp dụng cho `scheduled`: thiếu ngày/giờ cụ thể trong hội thoại -> ép về `needs_clarification`."""
    if result.outcome.value != "scheduled":
        return result
    text = _grounding_text(request)
    has_date = _CONCRETE_DATE_RE.search(text) is not None
    has_time = _CONCRETE_TIME_RE.search(text) is not None
    if has_date and has_time:
        return result
    if not has_date and not has_time:
        question = "Nhóm định họp vào ngày nào và lúc mấy giờ?"
    elif not has_date:
        question = "Nhóm định họp vào ngày nào?"
    else:
        question = "Nhóm định họp lúc mấy giờ?"
    return AnalyzeResult(
        outcome="needs_clarification",
        evidenceMessageIds=list(result.evidenceMessageIds),
        reminder=None,
        question=question,
    )


def _parse_llm_payload(
    raw_content: str,
    request: AnalyzeRequest,
    context: BuiltContext,
) -> AnalyzeResult:
    cleaned = _strip_json_fences(raw_content)
    try:
        data = json.loads(cleaned)
    except json.JSONDecodeError as exc:
        raise LLMClientError(f"Nội dung LLM không phải JSON hợp lệ: {exc}") from exc

    if not isinstance(data, dict):
        raise LLMClientError("JSON đầu ra từ LLM phải là object")

    if "evidenceShortIds" not in data:
        raise LLMClientError("Thiếu trường evidenceShortIds trong đầu ra LLM")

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

    result = _enforce_grounding(request, result)
    validate_pair(request, result)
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
