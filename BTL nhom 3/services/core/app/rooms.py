import base64
from datetime import datetime
import secrets
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, ConfigDict, Field

from .auth import room_user
from .database import database
from .errors import ApiError, forbidden, invalid_input, not_found

router = APIRouter(prefix="/api/v1", tags=["Phòng chat"])


class RequestBody(BaseModel):
    model_config = ConfigDict(extra="forbid")


class GroupInput(RequestBody):
    name: str = Field(min_length=1)


class MembershipInput(RequestBody):
    userId: UUID


class JoinGroupInput(RequestBody):
    inviteCode: str = Field(min_length=1)


class MessageInput(RequestBody):
    text: str = Field(min_length=1)
    replyToId: UUID = None


def group_id_from_path(raw_id):
    try:
        return UUID(raw_id)
    except ValueError:
        raise not_found("Không tìm thấy phòng.") from None


def encode_cursor(timestamp: datetime, item_id: UUID) -> str:
    raw = f"{timestamp.isoformat()}|{item_id}".encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def decode_cursor(cursor: str) -> tuple[datetime, UUID]:
    try:
        if not cursor:
            raise ValueError
        padded = cursor + "=" * (-len(cursor) % 4)
        raw = base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8")
        ts_raw, id_raw = raw.split("|", 1)
        timestamp = datetime.fromisoformat(ts_raw)
        item_id = UUID(id_raw)
        if timestamp.tzinfo is None or encode_cursor(timestamp, item_id) != cursor:
            raise ValueError
        return timestamp, item_id
    except (ValueError, UnicodeDecodeError, TypeError):
        raise ApiError(400, "INVALID_QUERY", "Cursor không hợp lệ.") from None


def group_response(row):
    group = {"id": row["id"], "name": row["name"], "myRole": row["role"]}
    if row["role"] == "owner":
        group["inviteCode"] = row["invite_code"]
    return group


def membership_response(row, display_name=None):
    membership = {
        "id": row["id"],
        "groupId": row["group_id"],
        "userId": row["user_id"],
        "role": row["role"],
        "joinedAt": row["joined_at"],
    }
    if display_name is not None:
        membership["displayName"] = display_name
    return membership


def insert_member(connection, group_id, target_user_id, conflict_message):
    membership = connection.execute(
        """INSERT INTO memberships (group_id, user_id, role) VALUES (%s, %s, 'member')
           ON CONFLICT (group_id, user_id) DO NOTHING RETURNING id, group_id, user_id, role, joined_at""",
        (group_id, target_user_id),
    ).fetchone()
    if membership is None:
        raise ApiError(409, "CONFLICT", conflict_message)
    return membership_response(membership)


def require_membership(connection, group_id, user_id, *, owner=False):
    record = connection.execute(
        """SELECT g.id, g.name, g.invite_code, m.role FROM groups g LEFT JOIN memberships m
             ON m.group_id = g.id AND m.user_id = %s WHERE g.id = %s""", (user_id, group_id),
    ).fetchone()
    if record is None:
        raise not_found("Không tìm thấy phòng.")
    if owner and record["role"] != "owner":
        raise forbidden("Chỉ chủ phòng có quyền thêm thành viên.")
    if record["role"] is None:
        raise forbidden("Cần tư cách thành viên trong phòng.")
    return record


@router.post("/groups", status_code=201, operation_id="createGroup")
def create_group(body: GroupInput, user_id=Depends(room_user), connection=Depends(database)):
    group = connection.execute(
        "INSERT INTO groups (name, invite_code) VALUES (%s, %s) RETURNING id, name, invite_code",
        (body.name, secrets.token_urlsafe(24)),
    ).fetchone()
    connection.execute(
        "INSERT INTO memberships (group_id, user_id, role) VALUES (%s, %s, 'owner')", (group["id"], user_id)
    )
    return group_response({**group, "role": "owner"})


@router.get("/groups/{groupId}", operation_id="getGroup")
def get_group(groupId: str, user_id=Depends(room_user), connection=Depends(database)):
    group_id = group_id_from_path(groupId)
    record = require_membership(connection, group_id, user_id)
    return group_response(record)


@router.post("/memberships", status_code=201, operation_id="joinGroup")
def join_group(body: JoinGroupInput, user_id=Depends(room_user), connection=Depends(database)):
    group = connection.execute(
        "SELECT id FROM groups WHERE invite_code = %s", (body.inviteCode,)
    ).fetchone()
    if group is None:
        raise not_found("Không tìm thấy mã mời.")
    return insert_member(connection, group["id"], user_id, "Tài khoản đã tham gia phòng.")


@router.get("/me/groups", operation_id="listMyGroups")
def list_my_groups(
    cursor: str | None = None,
    limit: int = Query(20, ge=1, le=100),
    user_id=Depends(room_user),
    connection=Depends(database),
):
    where = "m.user_id = %s"
    params = [user_id]
    if cursor is not None:
        cursor_joined_at, cursor_group_id = decode_cursor(cursor)
        where += " AND (m.joined_at < %s OR (m.joined_at = %s AND g.id > %s))"
        params.extend((cursor_joined_at, cursor_joined_at, cursor_group_id))
    params.append(limit + 1)
    rows = connection.execute(
        f"""SELECT g.id, g.name, g.invite_code, m.role, m.joined_at
            FROM memberships m
            JOIN groups g ON g.id = m.group_id
            WHERE {where}
            ORDER BY m.joined_at DESC, g.id ASC
            LIMIT %s""",
        tuple(params),
    ).fetchall()
    page = rows[:limit]
    return {
        "items": [group_response(row) for row in page],
        "nextCursor": encode_cursor(page[-1]["joined_at"], page[-1]["id"]) if len(rows) > limit else None,
    }


@router.get("/groups/{groupId}/memberships", operation_id="listGroupMembers")
def list_group_members(
    groupId: str,
    cursor: str | None = None,
    limit: int = Query(20, ge=1, le=100),
    user_id=Depends(room_user),
    connection=Depends(database),
):
    group_id = group_id_from_path(groupId)
    require_membership(connection, group_id, user_id)
    where = "m.group_id = %s"
    params = [group_id]
    if cursor is not None:
        cursor_joined_at, cursor_membership_id = decode_cursor(cursor)
        where += " AND (m.joined_at > %s OR (m.joined_at = %s AND m.id > %s))"
        params.extend((cursor_joined_at, cursor_joined_at, cursor_membership_id))
    params.append(limit + 1)
    rows = connection.execute(
        f"""SELECT m.id, m.group_id, m.user_id, m.role, m.joined_at, u.display_name, u.deleted_at
            FROM memberships m
            JOIN users u ON u.id = m.user_id
            WHERE {where}
            ORDER BY m.joined_at ASC, m.id ASC
            LIMIT %s""",
        tuple(params),
    ).fetchall()
    page = rows[:limit]
    return {
        "items": [
            membership_response(
                row,
                display_name="Người dùng ứng dụng" if row["deleted_at"] is not None else row["display_name"],
            )
            for row in page
        ],
        "nextCursor": encode_cursor(page[-1]["joined_at"], page[-1]["id"]) if len(rows) > limit else None,
    }


@router.post("/groups/{groupId}/memberships", status_code=201, operation_id="addGroupMember")
def add_member(groupId: str, body: MembershipInput, user_id=Depends(room_user), connection=Depends(database)):
    group_id = group_id_from_path(groupId)
    require_membership(connection, group_id, user_id, owner=True)
    target = connection.execute(
        "SELECT id FROM users WHERE id = %s AND deleted_at IS NULL FOR SHARE", (body.userId,)
    ).fetchone()
    if target is None:
        raise not_found("Không tìm thấy tài khoản đích.")
    return insert_member(connection, group_id, body.userId, "Tài khoản đã là thành viên của phòng.")


def message_response(row):
    message = {"id": row["id"], "groupId": row["group_id"], "senderType": row["sender_type"],
               "senderId": row["sender_id"], "text": row["text"], "replyToId": row["reply_to_id"],
               "seq": row["seq"], "sentAt": row["sent_at"]}
    if row.get("sender_deleted_at") is not None:
        message["senderDisplayName"] = "Người dùng ứng dụng"
    return message


@router.post("/groups/{groupId}/messages", status_code=201, operation_id="createMessage")
def create_message(groupId: str, body: MessageInput, user_id=Depends(room_user), connection=Depends(database)):
    group_id = group_id_from_path(groupId)
    require_membership(connection, group_id, user_id)
    if body.replyToId is not None:
        parent = connection.execute(
            "SELECT id FROM messages WHERE group_id = %s AND id = %s", (group_id, body.replyToId)
        ).fetchone()
        if parent is None:
            raise invalid_input("Tin được trả lời phải thuộc cùng phòng.")
    counter = connection.execute(
        "UPDATE groups SET last_message_seq = last_message_seq + 1 WHERE id = %s RETURNING last_message_seq",
        (group_id,),
    ).fetchone()
    message = connection.execute(
        """INSERT INTO messages (group_id, sender_id, text, reply_to_id, seq)
           VALUES (%s, %s, %s, %s, %s) RETURNING *""",
        (group_id, user_id, body.text, body.replyToId, counter["last_message_seq"]),
    ).fetchone()
    return message_response(message)


@router.get("/groups/{groupId}/messages", operation_id="listMessages")
def list_messages(groupId: str, after: str | None = None, limit: int = Query(20, ge=1, le=100),
                  user_id=Depends(room_user), connection=Depends(database)):
    group_id = group_id_from_path(groupId)
    require_membership(connection, group_id, user_id)
    try:
        after_seq = int(after) if after is not None else 0
        if after is not None and (not 1 <= after_seq <= 2**63 - 1 or str(after_seq) != after):
            raise ValueError
    except ValueError:
        raise ApiError(400, "INVALID_QUERY", "Cursor không hợp lệ.") from None
    messages = connection.execute(
        """SELECT m.*, u.deleted_at AS sender_deleted_at FROM messages m LEFT JOIN users u ON m.sender_id = u.id
           WHERE m.group_id = %s AND m.seq > %s ORDER BY m.seq LIMIT %s""", (group_id, after_seq, limit + 1),
    ).fetchall()
    page = messages[:limit]
    return {"items": [message_response(row) for row in page],
            "nextCursor": str(page[-1]["seq"]) if len(messages) > limit else None}
