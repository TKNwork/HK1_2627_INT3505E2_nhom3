"""Hợp đồng nội bộ Core -> AI (W13-13). Core gọi AI, AI chỉ trả kết quả phân tích.

Quy tắc:
- Core lọc bỏ tin nhắn senderType=ai trước khi gửi sang AI.
- Core tự bổ sung reminderId, status, errorCode, xử lý Idempotency-Key và phát sự kiện.
- leadMinutes = None khi hội thoại không nêu rõ; Core tự áp giá trị mặc định.
"""
from __future__ import annotations

from datetime import datetime
from enum import Enum
from typing import Optional
from uuid import UUID
from zoneinfo import ZoneInfo

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


def _check_tz(value: str) -> str:
    try:
        ZoneInfo(value)
    except Exception as exc:  # noqa: BLE001
        raise ValueError("timezone phải là tên IANA hợp lệ") from exc
    return value


class ConversationMessage(_Strict):
    id: UUID
    seq: int = Field(ge=1)
    text: str = Field(min_length=1)


class AnalyzeRequest(_Strict):
    groupId: UUID
    triggerMessageId: UUID
    focusMessageId: Optional[UUID] = None
    timezone: str = Field(min_length=1)
    messages: list[ConversationMessage] = Field(min_length=1)

    _tz = field_validator("timezone")(_check_tz)

    @model_validator(mode="after")
    def _check_messages(self) -> "AnalyzeRequest":
        seqs = [m.seq for m in self.messages]
        if seqs != sorted(seqs) or len(set(seqs)) != len(seqs):
            raise ValueError("messages phải tăng dần theo seq, không trùng")
        ids = {m.id for m in self.messages}
        if len(ids) != len(self.messages):
            raise ValueError("id tin nhắn không được trùng")
        if self.triggerMessageId not in ids:
            raise ValueError("triggerMessageId phải nằm trong messages")
        if self.focusMessageId is not None and self.focusMessageId not in ids:
            raise ValueError("focusMessageId phải nằm trong messages")
        return self


class Outcome(str, Enum):
    scheduled = "scheduled"
    needs_clarification = "needs_clarification"
    no_action = "no_action"


class ReminderDraft(_Strict):
    title: str = Field(min_length=1)
    startsAt: datetime
    timezone: str = Field(min_length=1)
    leadMinutes: Optional[int] = Field(default=None, ge=0)
    location: Optional[str] = None

    _tz = field_validator("timezone")(_check_tz)

    @field_validator("startsAt")
    @classmethod
    def _aware(cls, v: datetime) -> datetime:
        if v.tzinfo is None or v.utcoffset() is None:
            raise ValueError("startsAt phải có offset múi giờ")
        return v


class AnalyzeResult(_Strict):
    outcome: Outcome
    evidenceMessageIds: list[UUID]
    reminder: Optional[ReminderDraft] = None
    question: Optional[str] = Field(default=None, min_length=1)

    @model_validator(mode="after")
    def _check_outcome(self) -> "AnalyzeResult":
        if len(set(self.evidenceMessageIds)) != len(self.evidenceMessageIds):
            raise ValueError("evidenceMessageIds không được trùng lặp")
        if self.outcome is Outcome.scheduled:
            if self.reminder is None or self.question is not None:
                raise ValueError("scheduled cần reminder và question=null")
            if not self.evidenceMessageIds:
                raise ValueError("scheduled cần evidenceMessageIds")
        elif self.outcome is Outcome.needs_clarification:
            if self.question is None or self.reminder is not None:
                raise ValueError("needs_clarification cần question và reminder=null")
            if not self.evidenceMessageIds:
                raise ValueError("needs_clarification cần evidenceMessageIds")
        else:
            if self.reminder is not None or self.question is not None or self.evidenceMessageIds:
                raise ValueError("no_action: reminder, question null và evidence rỗng")
        return self


class InvalidEvidenceError(ValueError):
    """The analysis references messages outside its request."""


def validate_pair(request: AnalyzeRequest, result: AnalyzeResult) -> None:
    """Kiểm tra chéo: ID căn cứ phải thuộc request."""
    known = {m.id for m in request.messages}
    unknown = [i for i in result.evidenceMessageIds if i not in known]
    if unknown:
        raise InvalidEvidenceError(f"evidenceMessageIds không thuộc request: {unknown}")
