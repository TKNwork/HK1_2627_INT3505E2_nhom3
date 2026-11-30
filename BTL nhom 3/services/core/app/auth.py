import hashlib
import os
import secrets
from datetime import UTC, datetime, timedelta
from uuid import UUID

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from fastapi import APIRouter, Cookie, Depends, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, ConfigDict, EmailStr, Field

from .database import database
from .errors import ApiError, forbidden

router = APIRouter(prefix="/api/v1", tags=["Tài khoản và phiên"])
bearer = HTTPBearer(auto_error=False)
passwords = PasswordHasher()
dummy_password_hash = passwords.hash(secrets.token_urlsafe())
access_lifetime = timedelta(minutes=15)
session_lifetime = timedelta(days=7)


def signing_key():
    key = os.environ["JWT_SECRET"]
    if len(key.encode()) < 32:
        raise RuntimeError("JWT_SECRET must contain at least 32 bytes")
    return key


def unauthenticated():
    return ApiError(401, "UNAUTHENTICATED", "Thông tin xác thực không hợp lệ hoặc phiên đã hết hiệu lực.")


def user_response(user):
    return {
        "id": user["id"],
        "displayName": user["display_name"],
        "email": user["email"],
        "systemRole": user["system_role"],
        "status": user["status"],
    }


class RegisterInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    displayName: str = Field(min_length=1)
    email: EmailStr
    password: str = Field(min_length=1)


class Login(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: EmailStr
    password: str = Field(min_length=1)


@router.post("/users", status_code=201, operation_id="registerUser")
def register_user(body: RegisterInput, connection=Depends(database)):
    user = connection.execute(
        """INSERT INTO users (email, display_name, password_hash)
           VALUES (%s, %s, %s)
           ON CONFLICT (email) DO NOTHING
           RETURNING id, display_name, email, system_role, status""",
        (str(body.email).casefold(), body.displayName, passwords.hash(body.password)),
    ).fetchone()
    if user is None:
        raise ApiError(409, "CONFLICT", "Email đã tồn tại.")
    return user_response(user)


def hash_refresh_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def cookie_settings() -> dict:
    return {
        "httponly": True,
        "samesite": "lax",
        "path": "/api/v1/sessions",
        "secure": os.environ.get("COOKIE_SECURE", "false").lower() == "true",
    }


def issue_session_response(response: Response, user, session_id, now: datetime, refresh_token: str):
    access_token = jwt.encode(
        {
            "sub": str(user["id"]),
            "sid": str(session_id),
            "jti": secrets.token_urlsafe(16),
            "iat": now,
            "exp": now + access_lifetime,
        },
        signing_key(),
        algorithm="HS256",
    )
    response.set_cookie(
        "refreshToken",
        refresh_token,
        max_age=int(session_lifetime.total_seconds()),
        **cookie_settings(),
    )
    return {
        "accessToken": access_token,
        "tokenType": "Bearer",
        "expiresIn": int(access_lifetime.total_seconds()),
        "user": user_response(user),
    }


@router.post("/sessions", status_code=201, operation_id="createSession")
def login(body: Login, response: Response, connection=Depends(database)):
    user = connection.execute(
        "SELECT * FROM users WHERE email = %s AND deleted_at IS NULL", (str(body.email).casefold(),)
    ).fetchone()
    try:
        passwords.verify(user["password_hash"] if user else dummy_password_hash, body.password)
    except (VerificationError, InvalidHashError):
        raise unauthenticated() from None
    if user is None:
        raise unauthenticated()
    if user["status"] == "locked":
        raise forbidden("Tài khoản đã bị khóa.")

    now = datetime.now(UTC)
    refresh_token = secrets.token_urlsafe(48)
    session = connection.execute(
        "INSERT INTO sessions (user_id, refresh_token_hash, expires_at) VALUES (%s, %s, %s) RETURNING id",
        (user["id"], hash_refresh_token(refresh_token), now + session_lifetime),
    ).fetchone()
    return issue_session_response(response, user, session["id"], now, refresh_token)


@router.post("/sessions/refresh", operation_id="refreshSession")
def refresh_session(
    response: Response,
    refresh_token: str | None = Cookie(default=None, alias="refreshToken"),
    connection=Depends(database),
):
    if not refresh_token:
        raise unauthenticated()
    now = datetime.now(UTC)
    new_refresh_token = secrets.token_urlsafe(48)
    row = connection.execute(
        """UPDATE sessions s
           SET refresh_token_hash = %s, expires_at = %s
           FROM users u
           WHERE s.user_id = u.id
             AND s.refresh_token_hash = %s
             AND s.revoked_at IS NULL
             AND s.expires_at > now()
             AND u.deleted_at IS NULL
             AND u.status = 'active'
           RETURNING s.id AS session_id, u.id, u.display_name, u.email, u.system_role, u.status""",
        (hash_refresh_token(new_refresh_token), now + session_lifetime, hash_refresh_token(refresh_token)),
    ).fetchone()
    if row is None:
        raise unauthenticated()
    return issue_session_response(response, row, row["session_id"], now, new_refresh_token)


@router.delete("/sessions/current", status_code=204, operation_id="deleteCurrentSession")
def delete_current_session(
    refresh_token: str | None = Cookie(default=None, alias="refreshToken"),
    connection=Depends(database),
):
    if not refresh_token:
        raise unauthenticated()
    revoked = connection.execute(
        """UPDATE sessions s
           SET revoked_at = now()
           FROM users u
           WHERE s.user_id = u.id
             AND s.refresh_token_hash = %s
             AND s.revoked_at IS NULL
             AND s.expires_at > now()
             AND u.deleted_at IS NULL
           RETURNING s.id""",
        (hash_refresh_token(refresh_token),),
    ).fetchone()
    if revoked is None:
        raise unauthenticated()
    empty = Response(status_code=204)
    empty.delete_cookie("refreshToken", **cookie_settings())
    return empty


def authenticated_user(credentials: HTTPAuthorizationCredentials = Depends(bearer), connection=Depends(database)):
    if credentials is None:
        raise unauthenticated()
    try:
        claims = jwt.decode(
            credentials.credentials, signing_key(), algorithms=["HS256"],
            options={"require": ["sub", "sid", "iat", "exp"]},
        )
        user_id, session_id = UUID(claims["sub"]), UUID(claims["sid"])
    except (jwt.InvalidTokenError, ValueError, TypeError, AttributeError):
        raise unauthenticated() from None

    user = connection.execute(
        """SELECT u.id, u.display_name, u.email, u.system_role, u.status
           FROM sessions s JOIN users u ON u.id = s.user_id
           WHERE s.id = %s AND u.id = %s AND s.revoked_at IS NULL
             AND s.expires_at > now() AND u.deleted_at IS NULL""", (session_id, user_id),
    ).fetchone()
    if user is None or user["status"] != "active":
        raise unauthenticated()
    return user


def room_user(user=Depends(authenticated_user)):
    if user["system_role"] != "user":
        raise forbidden("Cần vai trò user để truy cập phòng.")
    return user["id"]


@router.get("/me", operation_id="getMe")
def get_me(user=Depends(authenticated_user)):
    return user_response(user)
