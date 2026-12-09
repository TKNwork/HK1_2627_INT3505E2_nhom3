from datetime import timezone
import hmac
import json
import re
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query, Response
from pydantic import AwareDatetime, BeforeValidator

from .auth import room_user, signing_key
from .database import database
from .errors import ApiError, forbidden, invalid_input, not_found
from .rooms import RequestBody, decode_cursor, encode_cursor, group_id_from_path, require_membership

router = APIRouter(prefix="/api/v1", tags=["Lịch nhắc"])


RFC3339 = re.compile(
    r"[0-9]{4}-[0-9]{2}-[0-9]{2}[Tt](?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]"
    r"(?:\.[0-9]+)?(?:[Zz]|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])",
)


def require_rfc3339(value: str) -> str:
    if not isinstance(value, str) or RFC3339.fullmatch(value) is None:
        raise ValueError("Thời điểm phải có định dạng RFC 3339 và kèm múi giờ.")
    return value


ReminderBound = Annotated[AwareDatetime, BeforeValidator(require_rfc3339)]


def reminder_response(row):
    return {"id": row["id"], "groupId": row["group_id"], "title": row["title"],
            "startsAt": row["starts_at"], "timezone": row["timezone"], "location": row["location"],
            "leadMinutes": row["lead_minutes"], "status": row["status"], "version": row["version"]}


def signature(group, status, start, end, position):
    bounds = [dt.astimezone(timezone.utc).isoformat() if dt else None for dt in (start, end)]
    data = json.dumps(["reminders", str(group), status, *bounds, position]).encode()
    return hmac.digest(signing_key().encode(), data, "sha256").hex()


@router.get("/groups/{groupId}/reminders", operation_id="listReminders")
def list_reminders(groupId: str, status: Literal["active", "cancelled"] | None = None,
                   start: ReminderBound | None = Query(None, alias="from"),
                   end: ReminderBound | None = Query(None, alias="to"), cursor: str | None = None,
                   limit: int = Query(20, ge=1, le=100), user_id=Depends(room_user), connection=Depends(database)):
    group = group_id_from_path(groupId)
    require_membership(connection, group, user_id)
    if start and end and start >= end:
        raise ApiError(400, "INVALID_QUERY", "from phải nhỏ hơn to.")
    conditions, params = ["group_id = %s"], [group]
    for clause, value in [("status = %s", status), ("starts_at >= %s", start), ("starts_at < %s", end)]:
        if value is not None:
            conditions.append(clause)
            params.append(value)
    if cursor is not None:
        position, _, mac = cursor.partition(".")
        if not hmac.compare_digest(mac.encode(), signature(group, status, start, end, position).encode()):
            raise ApiError(400, "INVALID_QUERY", "Cursor không hợp lệ cho bộ lọc này.")
        conditions.append("(starts_at, id) > (%s, %s)")
        params.extend(decode_cursor(position))
    rows = connection.execute("SELECT * FROM reminders WHERE " + " AND ".join(conditions)
                              + " ORDER BY starts_at, id LIMIT %s", [*params, limit + 1]).fetchall()
    page = rows[:limit]
    next_cursor = None
    if len(rows) > limit:
        position = encode_cursor(page[-1]["starts_at"], page[-1]["id"])
        next_cursor = position + "." + signature(group, status, start, end, position)
    return {"items": [reminder_response(row) for row in page], "nextCursor": next_cursor}


class Reschedule(RequestBody):
    startsAt: ReminderBound


class Cancel(RequestBody):
    status: Literal["cancelled"]


@router.patch("/groups/{groupId}/reminders/{reminderId}", operation_id="updateReminder")
def update_reminder(groupId: str, reminderId: str, body: Reschedule | Cancel, response: Response,
                    if_match: str | None = Header(None), user_id=Depends(room_user), connection=Depends(database)):
    group = group_id_from_path(groupId)
    if require_membership(connection, group, user_id)["role"] != "owner":
        raise forbidden("Chỉ chủ phòng được đổi giờ hoặc hủy lịch.")
    try:
        reminder_id = UUID(reminderId)
    except ValueError:
        raise not_found("Không tìm thấy lịch trong phòng.") from None
    row = connection.execute("SELECT * FROM reminders WHERE group_id=%s AND id=%s FOR UPDATE",
                             (group, reminder_id)).fetchone()
    if row is None:
        raise not_found("Không tìm thấy lịch trong phòng.")
    if if_match is None:
        raise ApiError(428, "PRECONDITION_REQUIRED", "Cần gửi If-Match.")
    if if_match != f'"v{row["version"]}"':
        raise ApiError(412, "VERSION_MISMATCH", "Phiên bản lịch đã thay đổi.")
    if row["status"] == "cancelled":
        raise invalid_input("Lịch đã hủy.")
    if isinstance(body, Reschedule):
        row["starts_at"] = body.startsAt
    else:
        row["status"] = "cancelled"
    saved = connection.execute(
        """UPDATE reminders SET starts_at=%s, status=%s, version=version+1, updated_at=now()
           WHERE id=%s RETURNING *""", (row["starts_at"], row["status"], reminder_id),
    ).fetchone()
    response.headers["ETag"] = f'"v{saved["version"]}"'
    return reminder_response(saved)
