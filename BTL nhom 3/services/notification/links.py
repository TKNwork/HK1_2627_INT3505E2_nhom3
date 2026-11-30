import hashlib
import os
import re
import secrets
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Response
from psycopg.errors import UniqueViolation
from pydantic import BaseModel, ConfigDict

from database import connect

code_pattern = re.compile(r"[A-Za-z0-9_-]{32}")


def require_internal_key(key: Annotated[str | None, Header(alias="X-Internal-Api-Key")] = None):
    expected = os.environ.get("NOTIFICATION_INTERNAL_API_KEY", "")
    if not expected:
        raise HTTPException(503, "API nội bộ Notification chưa được cấu hình.")
    if not key or not secrets.compare_digest(key.encode(), expected.encode()):
        raise HTTPException(401, "Khóa API nội bộ không hợp lệ.")


router = APIRouter(prefix="/internal/v1/telegram", tags=["Telegram"], dependencies=[Depends(require_internal_key)])


class LinkCodeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    userId: UUID


class LinkCode(BaseModel):
    deepLink: str
    expiresAt: datetime


class LinkStatus(BaseModel):
    linked: bool
    linkedAt: datetime | None


def bot_username() -> str:
    username = os.environ.get("TELEGRAM_BOT_USERNAME", "").strip()
    if not re.fullmatch(r"[A-Za-z0-9_]{5,32}", username):
        raise ValueError("TELEGRAM_BOT_USERNAME cần là username của bot, không có @.")
    return username


def hash_code(code: str) -> str:
    return hashlib.sha256(code.encode()).hexdigest()


@router.post("/link-codes", status_code=201, response_model=LinkCode)
def create_link_code(body: LinkCodeRequest, response: Response):
    try:
        username = bot_username()
    except ValueError as error:
        raise HTTPException(503, str(error)) from None
    code = secrets.token_urlsafe(24)
    with connect() as connection:
        row = connection.execute(
            """INSERT INTO telegram_links (user_id, code_hash, code_expires_at)
               VALUES (%s, %s, clock_timestamp() + interval '10 minutes')
               ON CONFLICT (user_id) DO UPDATE SET code_hash = EXCLUDED.code_hash,
                   code_expires_at = clock_timestamp() + interval '10 minutes'
               WHERE telegram_links.telegram_chat_id IS NULL
               RETURNING code_expires_at""",
            (body.userId, hash_code(code)),
        ).fetchone()
    if row is None:
        raise HTTPException(409, "Tài khoản đã liên kết Telegram.")
    response.headers["Cache-Control"] = "no-store"
    return {"deepLink": f"https://t.me/{username}?start={code}", "expiresAt": row["code_expires_at"]}


@router.get("/links/{userId}", response_model=LinkStatus)
def link_status(userId: UUID):
    with connect() as connection:
        row = connection.execute("SELECT linked_at FROM telegram_links WHERE user_id = %s", (userId,)).fetchone()
    linked_at = row["linked_at"] if row else None
    return {"linked": linked_at is not None, "linkedAt": linked_at}


def redeem_code(code: str, chat_id: int) -> Literal["linked", "invalid_code", "chat_in_use"]:
    if not code_pattern.fullmatch(code):
        return "invalid_code"
    digest = hash_code(code)
    try:
        with connect() as connection:
            updated = connection.execute(
                """UPDATE telegram_links SET telegram_chat_id = %s, linked_at = clock_timestamp()
                   WHERE code_hash = %s AND code_expires_at > clock_timestamp() AND telegram_chat_id IS NULL
                   RETURNING user_id""",
                (chat_id, digest),
            ).fetchone()
            if updated is not None:
                return "linked"
            # Telegram can redeliver an update before polling confirms its offset.
            replay = connection.execute(
                """SELECT user_id FROM telegram_links WHERE code_hash = %s AND telegram_chat_id = %s
                   AND code_expires_at > clock_timestamp()""", (digest, chat_id),
            ).fetchone()
            return "linked" if replay else "invalid_code"
    except UniqueViolation:
        return "chat_in_use"
