"""Personal user calendar and aggregated room/AI schedule endpoints."""

import base64
from datetime import date, time
import hmac
import json
import re
from typing import Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Query, Response
from pydantic import Field, field_validator, model_validator

from .auth import room_user, signing_key
from .database import database
from .errors import ApiError, not_found
from .rooms import RequestBody, group_id_from_path, require_membership

router = APIRouter(prefix="/api/v1", tags=["Lịch cá nhân"])

PLAIN_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
PLAIN_TIME_RE = re.compile(r"^([01]\d|2[0-3]):([0-5]\d)$")

CategoryType = Literal["personal", "meeting", "deadline"]
PriorityType = Literal["high", "medium", "low"]
CalendarSourceFilter = Literal["all", "manual", "ai", "room"]


def _clean_required_text(value: str, field_label: str) -> str:
    cleaned = value.strip()
    if not cleaned:
        raise ValueError(f"{field_label} không được để trống.")
    return cleaned


def _clean_optional_text(value: str | None) -> str | None:
    if value is None:
        return None
    cleaned = value.strip()
    return cleaned or None


def _parse_plain_date_value(value: str) -> date:
    if not isinstance(value, str) or PLAIN_DATE_RE.fullmatch(value.strip()) is None:
        raise ValueError("Ngày phải có định dạng YYYY-MM-DD.")
    return date.fromisoformat(value.strip())


def _parse_plain_time_value(value: str) -> time:
    if not isinstance(value, str):
        raise ValueError("Giờ phải có định dạng HH:MM.")
    match = PLAIN_TIME_RE.fullmatch(value.strip())
    if match is None:
        raise ValueError("Giờ phải có định dạng HH:MM (00:00–23:59).")
    return time(int(match[1]), int(match[2]))


def _validate_iana_timezone(value: str) -> str:
    cleaned = value.strip() if isinstance(value, str) else ""
    if not cleaned:
        raise ValueError("Múi giờ không được để trống.")
    try:
        ZoneInfo(cleaned)
    except Exception as exc:  # noqa: BLE001
        raise ValueError("Múi giờ phải là tên IANA hợp lệ.") from exc
    return cleaned


def _parse_query_plain_date(raw: str | None) -> date | None:
    if raw is None:
        return None
    if PLAIN_DATE_RE.fullmatch(raw) is None:
        raise ApiError(400, "INVALID_QUERY", "Ngày lọc phải theo định dạng YYYY-MM-DD.")
    try:
        return date.fromisoformat(raw)
    except ValueError:
        raise ApiError(400, "INVALID_QUERY", "Ngày lọc không tồn tại trên lịch.") from None


def _event_id_from_path(raw_id: str) -> UUID:
    try:
        return UUID(raw_id)
    except ValueError:
        raise not_found("Không tìm thấy sự kiện lịch.") from None


def _encode_event_position(event_date: date, event_time: time, item_id: UUID) -> str:
    raw = f"{event_date.isoformat()}|{event_time.strftime('%H:%M')}|{item_id}".encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _decode_event_position(position: str) -> tuple[date, time, UUID]:
    try:
        if not position:
            raise ValueError
        padded = position + "=" * (-len(position) % 4)
        raw = base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8")
        d_raw, t_raw, id_raw = raw.split("|", 2)
        parsed_date = _parse_plain_date_value(d_raw)
        parsed_time = _parse_plain_time_value(t_raw)
        item_id = UUID(id_raw)
        if _encode_event_position(parsed_date, parsed_time, item_id) != position:
            raise ValueError
        return parsed_date, parsed_time, item_id
    except (ValueError, UnicodeDecodeError, TypeError):
        raise ApiError(400, "INVALID_QUERY", "Cursor không hợp lệ.") from None


def _event_cursor_signature(
    user_id: UUID,
    from_date: date | None,
    to_date: date | None,
    category: str | None,
    done: bool | None,
    position: str,
) -> str:
    data = json.dumps([
        "calendar-events",
        str(user_id),
        from_date.isoformat() if from_date else None,
        to_date.isoformat() if to_date else None,
        category,
        done,
        position,
    ]).encode("utf-8")
    return hmac.digest(signing_key().encode(), data, "sha256").hex()


def calendar_event_response(row) -> dict:
    return {
        "id": row["id"],
        "source": "manual",
        "title": row["title"],
        "date": row["event_date"].isoformat(),
        "time": row["event_time"].strftime("%H:%M"),
        "timezone": row["timezone"],
        "category": row["category"],
        "priority": row["priority"],
        "done": row["done"],
        "location": row["location"],
        "note": row["note"],
        "leadMinutes": row["lead_minutes"],
        "groupId": row["group_id"],
        "groupName": row.get("group_name"),
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def calendar_room_reminder_response(row) -> dict:
    return {
        "id": row["id"],
        "groupId": row["group_id"],
        "groupName": row["group_name"],
        "myRole": row["my_role"],
        "title": row["title"],
        "startsAt": row["starts_at"],
        "timezone": row["timezone"],
        "location": row["location"],
        "leadMinutes": row["lead_minutes"],
        "status": row["status"],
        "version": row["version"],
        "origin": "ai" if row["analysis_run_id"] is not None else "manual",
        "analysisRunId": row["analysis_run_id"],
        "evidenceMessageIds": row["evidence_message_ids"] or [],
    }


class CreateCalendarEventInput(RequestBody):
    title: str = Field(min_length=1, max_length=200)
    date: str
    time: str = "09:00"
    timezone: str = Field(default="Asia/Ho_Chi_Minh", min_length=1)
    category: CategoryType = "personal"
    priority: PriorityType = "medium"
    location: str | None = Field(default=None, max_length=200)
    note: str | None = Field(default=None, max_length=1000)
    leadMinutes: int = Field(default=15, ge=0, le=10080)
    groupId: UUID | None = None

    @field_validator("title")
    @classmethod
    def _validate_title(cls, value: str) -> str:
        return _clean_required_text(value, "Tên công việc")

    @field_validator("date")
    @classmethod
    def _validate_date(cls, value: str) -> str:
        return _parse_plain_date_value(value).isoformat()

    @field_validator("time")
    @classmethod
    def _validate_time(cls, value: str) -> str:
        return _parse_plain_time_value(value).strftime("%H:%M")

    @field_validator("timezone")
    @classmethod
    def _validate_timezone(cls, value: str) -> str:
        return _validate_iana_timezone(value)

    @field_validator("location", "note")
    @classmethod
    def _validate_optional(cls, value: str | None) -> str | None:
        return _clean_optional_text(value)


class UpdateCalendarEventInput(RequestBody):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    date: str | None = None
    time: str | None = None
    timezone: str | None = Field(default=None, min_length=1)
    category: CategoryType | None = None
    priority: PriorityType | None = None
    done: bool | None = None
    location: str | None = Field(default=None, max_length=200)
    note: str | None = Field(default=None, max_length=1000)
    leadMinutes: int | None = Field(default=None, ge=0, le=10080)
    groupId: UUID | None = None

    @field_validator("title")
    @classmethod
    def _validate_title(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return _clean_required_text(value, "Tên công việc")

    @field_validator("date")
    @classmethod
    def _validate_date(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return _parse_plain_date_value(value).isoformat()

    @field_validator("time")
    @classmethod
    def _validate_time(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return _parse_plain_time_value(value).strftime("%H:%M")

    @field_validator("timezone")
    @classmethod
    def _validate_timezone(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return _validate_iana_timezone(value)

    @field_validator("location", "note")
    @classmethod
    def _validate_optional(cls, value: str | None) -> str | None:
        return _clean_optional_text(value)

    @model_validator(mode="after")
    def _check_non_empty_and_required(self) -> "UpdateCalendarEventInput":
        if not self.model_fields_set:
            raise ValueError("Cần gửi ít nhất một trường để cập nhật.")
        non_nullable = ("title", "date", "time", "timezone", "category", "priority", "done", "leadMinutes")
        for field_name in non_nullable:
            if field_name in self.model_fields_set and getattr(self, field_name) is None:
                raise ValueError(f"Trường {field_name} không được đặt là null.")
        return self


@router.get("/me/calendar", operation_id="getMyCalendar")
def get_my_calendar(
    start: str | None = Query(None, alias="from"),
    end: str | None = Query(None, alias="to"),
    source: CalendarSourceFilter = "all",
    groupId: str | None = None,
    user_id=Depends(room_user),
    connection=Depends(database),
):
    from_date = _parse_query_plain_date(start)
    to_date = _parse_query_plain_date(end)
    if from_date and to_date and from_date > to_date:
        raise ApiError(400, "INVALID_QUERY", "from không được lớn hơn to.")

    parsed_group_id: UUID | None = None
    if groupId is not None:
        try:
            parsed_group_id = UUID(groupId)
        except ValueError:
            raise ApiError(400, "INVALID_QUERY", "groupId không hợp lệ.") from None
        require_membership(connection, parsed_group_id, user_id)

    personal_rows = []
    if source in ("all", "manual"):
        p_conditions = ["e.user_id = %s"]
        p_params: list = [user_id]
        if from_date is not None:
            p_conditions.append("e.event_date >= %s")
            p_params.append(from_date)
        if to_date is not None:
            p_conditions.append("e.event_date <= %s")
            p_params.append(to_date)
        if parsed_group_id is not None:
            p_conditions.append("e.group_id = %s")
            p_params.append(parsed_group_id)
        personal_rows = connection.execute(
            f"""SELECT e.*, g.name AS group_name
                FROM user_calendar_events e
                LEFT JOIN groups g ON g.id = e.group_id
                WHERE {' AND '.join(p_conditions)}
                ORDER BY e.event_date ASC, e.event_time ASC, e.id ASC""",
            tuple(p_params),
        ).fetchall()

    r_conditions: list[str] = []
    r_params: list = [user_id]
    if source == "ai":
        r_conditions.append("r.analysis_run_id IS NOT NULL")
    elif source == "manual":
        r_conditions.append("r.analysis_run_id IS NULL")
    if parsed_group_id is not None:
        r_conditions.append("r.group_id = %s")
        r_params.append(parsed_group_id)
    if from_date is not None:
        r_conditions.append("(r.starts_at AT TIME ZONE r.timezone)::date >= %s")
        r_params.append(from_date)
    if to_date is not None:
        r_conditions.append("(r.starts_at AT TIME ZONE r.timezone)::date <= %s")
        r_params.append(to_date)

    where_clause = f"WHERE {' AND '.join(r_conditions)}" if r_conditions else ""
    reminder_rows = connection.execute(
        f"""SELECT r.*, g.name AS group_name, m.role AS my_role,
                   COALESCE(ar.evidence_message_ids, '{{}}'::uuid[]) AS evidence_message_ids
            FROM reminders r
            JOIN memberships m ON m.group_id = r.group_id AND m.user_id = %s
            JOIN groups g ON g.id = r.group_id
            LEFT JOIN analysis_runs ar ON ar.id = r.analysis_run_id
            {where_clause}
            ORDER BY r.starts_at ASC, r.id ASC""",
        tuple(r_params),
    ).fetchall()

    return {
        "personalEvents": [calendar_event_response(row) for row in personal_rows],
        "roomReminders": [calendar_room_reminder_response(row) for row in reminder_rows],
    }


@router.get("/me/calendar-events", operation_id="listMyCalendarEvents")
def list_my_calendar_events(
    start: str | None = Query(None, alias="from"),
    end: str | None = Query(None, alias="to"),
    category: CategoryType | None = None,
    done: bool | None = None,
    cursor: str | None = None,
    limit: int = Query(50, ge=1, le=100),
    user_id=Depends(room_user),
    connection=Depends(database),
):
    from_date = _parse_query_plain_date(start)
    to_date = _parse_query_plain_date(end)
    if from_date and to_date and from_date > to_date:
        raise ApiError(400, "INVALID_QUERY", "from không được lớn hơn to.")

    conditions = ["e.user_id = %s"]
    params: list = [user_id]
    if from_date is not None:
        conditions.append("e.event_date >= %s")
        params.append(from_date)
    if to_date is not None:
        conditions.append("e.event_date <= %s")
        params.append(to_date)
    if category is not None:
        conditions.append("e.category = %s")
        params.append(category)
    if done is not None:
        conditions.append("e.done = %s")
        params.append(done)

    if cursor is not None:
        position, _, mac = cursor.partition(".")
        expected_mac = _event_cursor_signature(user_id, from_date, to_date, category, done, position)
        if not hmac.compare_digest(mac.encode("utf-8"), expected_mac.encode("utf-8")):
            raise ApiError(400, "INVALID_QUERY", "Cursor không hợp lệ cho bộ lọc này.")
        cursor_date, cursor_time, cursor_id = _decode_event_position(position)
        conditions.append("(e.event_date, e.event_time, e.id) > (%s, %s, %s)")
        params.extend((cursor_date, cursor_time, cursor_id))

    rows = connection.execute(
        f"""SELECT e.*, g.name AS group_name
            FROM user_calendar_events e
            LEFT JOIN groups g ON g.id = e.group_id
            WHERE {' AND '.join(conditions)}
            ORDER BY e.event_date ASC, e.event_time ASC, e.id ASC
            LIMIT %s""",
        tuple([*params, limit + 1]),
    ).fetchall()

    page = rows[:limit]
    next_cursor = None
    if len(rows) > limit:
        position = _encode_event_position(page[-1]["event_date"], page[-1]["event_time"], page[-1]["id"])
        next_cursor = position + "." + _event_cursor_signature(
            user_id, from_date, to_date, category, done, position
        )
    return {
        "items": [calendar_event_response(row) for row in page],
        "nextCursor": next_cursor,
    }


@router.post("/me/calendar-events", status_code=201, operation_id="createMyCalendarEvent")
def create_my_calendar_event(
    body: CreateCalendarEventInput,
    user_id=Depends(room_user),
    connection=Depends(database),
):
    if body.groupId is not None:
        require_membership(connection, body.groupId, user_id)

    row = connection.execute(
        """WITH inserted AS (
               INSERT INTO user_calendar_events
                   (user_id, group_id, title, event_date, event_time, timezone,
                    category, priority, location, note, lead_minutes)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
               RETURNING *
           )
           SELECT i.*, g.name AS group_name
           FROM inserted i
           LEFT JOIN groups g ON g.id = i.group_id""",
        (
            user_id,
            body.groupId,
            body.title,
            body.date,
            body.time,
            body.timezone,
            body.category,
            body.priority,
            body.location,
            body.note,
            body.leadMinutes,
        ),
    ).fetchone()
    return calendar_event_response(row)


@router.patch("/me/calendar-events/{eventId}", operation_id="updateMyCalendarEvent")
def update_my_calendar_event(
    eventId: str,
    body: UpdateCalendarEventInput,
    user_id=Depends(room_user),
    connection=Depends(database),
):
    event_id = _event_id_from_path(eventId)
    existing = connection.execute(
        "SELECT * FROM user_calendar_events WHERE id = %s AND user_id = %s FOR UPDATE",
        (event_id, user_id),
    ).fetchone()
    if existing is None:
        raise not_found("Không tìm thấy sự kiện lịch.")

    fields = body.model_fields_set
    if "groupId" in fields and body.groupId is not None:
        require_membership(connection, body.groupId, user_id)

    next_values = {
        "title": body.title if "title" in fields else existing["title"],
        "event_date": body.date if "date" in fields else existing["event_date"],
        "event_time": body.time if "time" in fields else existing["event_time"],
        "timezone": body.timezone if "timezone" in fields else existing["timezone"],
        "category": body.category if "category" in fields else existing["category"],
        "priority": body.priority if "priority" in fields else existing["priority"],
        "done": body.done if "done" in fields else existing["done"],
        "location": body.location if "location" in fields else existing["location"],
        "note": body.note if "note" in fields else existing["note"],
        "lead_minutes": body.leadMinutes if "leadMinutes" in fields else existing["lead_minutes"],
        "group_id": body.groupId if "groupId" in fields else existing["group_id"],
    }

    updated = connection.execute(
        """WITH updated AS (
               UPDATE user_calendar_events
               SET title = %s,
                   event_date = %s,
                   event_time = %s,
                   timezone = %s,
                   category = %s,
                   priority = %s,
                   done = %s,
                   location = %s,
                   note = %s,
                   lead_minutes = %s,
                   group_id = %s,
                   updated_at = now()
               WHERE id = %s AND user_id = %s
               RETURNING *
           )
           SELECT u.*, g.name AS group_name
           FROM updated u
           LEFT JOIN groups g ON g.id = u.group_id""",
        (
            next_values["title"],
            next_values["event_date"],
            next_values["event_time"],
            next_values["timezone"],
            next_values["category"],
            next_values["priority"],
            next_values["done"],
            next_values["location"],
            next_values["note"],
            next_values["lead_minutes"],
            next_values["group_id"],
            event_id,
            user_id,
        ),
    ).fetchone()
    return calendar_event_response(updated)


@router.delete("/me/calendar-events/{eventId}", status_code=204, operation_id="deleteMyCalendarEvent")
def delete_my_calendar_event(
    eventId: str,
    user_id=Depends(room_user),
    connection=Depends(database),
):
    event_id = _event_id_from_path(eventId)
    deleted = connection.execute(
        "DELETE FROM user_calendar_events WHERE id = %s AND user_id = %s RETURNING id",
        (event_id, user_id),
    ).fetchone()
    if deleted is None:
        raise not_found("Không tìm thấy sự kiện lịch.")
    return Response(status_code=204)
