"""POST /api/v1/groups/{groupId}/analysis-runs (issue #47 · T14-C02)."""

import json
from uuid import UUID

import psycopg
from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import JSONResponse
from psycopg.types.json import Jsonb
from pydantic import ValidationError

from . import analysis_queue
from .auth import room_user
from .database import database
from .errors import ApiError, invalid_input, not_found
from .rooms import RequestBody, group_id_from_path, require_membership

router = APIRouter(prefix="/api/v1", tags=["Phân tích AI"])

IDEMPOTENCY_HEADER = "Idempotency-Key"
MAX_IDEMPOTENCY_KEY_LENGTH = 128


class AnalysisRunInput(RequestBody):
    triggerMessageId: UUID
    focusMessageId: UUID = None  # optional, but explicit null is rejected like other UUID fields


def run_location(group_id, run_id) -> str:
    # Relative path: Gateway forwards /api/v1/* unchanged, so it is the public URL as well.
    return f"{router.prefix}/groups/{group_id}/analysis-runs/{run_id}"


def normalized_payload(body: AnalysisRunInput) -> dict:
    """C01 convention: canonical lowercase UUID strings, focusMessageId always present."""
    return {
        "triggerMessageId": str(body.triggerMessageId),
        "focusMessageId": str(body.focusMessageId) if body.focusMessageId is not None else None,
    }


def idempotency_key_from(request: Request) -> str:
    values = request.headers.getlist(IDEMPOTENCY_HEADER)
    if len(values) != 1 or not 1 <= len(values[0]) <= MAX_IDEMPOTENCY_KEY_LENGTH:
        raise invalid_input("Idempotency-Key là bắt buộc, dài 1–128 ký tự.")
    return values[0]


def parse_body(raw: bytes) -> AnalysisRunInput:
    try:
        data = json.loads(raw)
        if not isinstance(data, dict):
            raise ValueError
        return AnalysisRunInput.model_validate(data)
    except (ValueError, UnicodeDecodeError, ValidationError):
        raise invalid_input("Body phải có triggerMessageId (UUID) và focusMessageId tùy chọn (UUID).") from None


async def raw_body(request: Request) -> bytes:
    # Read raw bytes so membership (403/404) is checked before body validation (422).
    return await request.body()


def require_messages_in_group(connection, group_id, body: AnalysisRunInput):
    wanted = {body.triggerMessageId} | ({body.focusMessageId} if body.focusMessageId else set())
    found = {row["id"] for row in connection.execute(
        """SELECT id FROM messages
           WHERE group_id = %s AND sender_type = 'user' AND id = ANY(%s)""",
        (group_id, list(wanted)),
    ).fetchall()}
    if found != wanted:
        raise invalid_input("Tin tham chiếu phải là tin do người dùng gửi trong phòng đang phân tích.")


def insert_or_get_run(connection, user_id, group_id, key, body, payload):
    """Unique constraint decides races: INSERT ... ON CONFLICT DO NOTHING never aborts the
    transaction; if another transaction holds the key, PostgreSQL waits for it and then this
    statement inserts nothing, and the follow-up SELECT (new READ COMMITTED snapshot) sees it."""
    for _ in range(3):
        created = connection.execute(
            """INSERT INTO analysis_runs (requested_by, group_id, trigger_message_id, focus_message_id,
                   idempotency_key, request_payload)
               VALUES (%s, %s, %s, %s, %s, %s)
               ON CONFLICT (requested_by, group_id, idempotency_key) DO NOTHING
               RETURNING id, status""",
            (user_id, group_id, body.triggerMessageId, body.focusMessageId, key, Jsonb(payload)),
        ).fetchone()
        if created is not None:
            return created, True
        existing = connection.execute(
            """SELECT id, status, request_payload = %s AS same_payload FROM analysis_runs
               WHERE requested_by = %s AND group_id = %s AND idempotency_key = %s""",
            (Jsonb(payload), user_id, group_id, key),
        ).fetchone()
        if existing is not None:
            if not existing["same_payload"]:
                raise ApiError(409, "CONFLICT", "Cùng Idempotency-Key nhưng payload khác.")
            return existing, False
    raise RuntimeError("analysis run idempotency lookup did not converge")


@router.post("/groups/{groupId}/analysis-runs", status_code=202, operation_id="createAnalysisRun")
def create_analysis_run(
    groupId: str,
    request: Request,
    user_id=Depends(room_user),
    raw: bytes = Depends(raw_body),
    connection=Depends(database),
):
    group_id = group_id_from_path(groupId)
    require_membership(connection, group_id, user_id)
    key = idempotency_key_from(request)
    body = parse_body(raw)
    require_messages_in_group(connection, group_id, body)
    try:
        run, created = insert_or_get_run(connection, user_id, group_id, key, body, normalized_payload(body))
    except psycopg.errors.ForeignKeyViolation:
        connection.rollback()
        raise invalid_input("Tin tham chiếu phải là tin do người dùng gửi trong phòng đang phân tích.") from None
    # Commit before responding and before any worker/AI touches the run; no lock is kept.
    connection.commit()
    if created:
        analysis_queue.notify_new_run()
    return JSONResponse(
        status_code=202,
        content={"id": str(run["id"]), "status": run["status"]},
        headers={"Location": run_location(group_id, run["id"])},
    )


@router.get("/groups/{groupId}/analysis-runs/{runId}", operation_id="getAnalysisRun")
def get_analysis_run(groupId: str, runId: str, response: Response,
                     user_id=Depends(room_user), connection=Depends(database)):
    group_id = group_id_from_path(groupId)
    require_membership(connection, group_id, user_id)
    try:
        run_id = UUID(runId)
    except ValueError:
        raise not_found("Không tìm thấy lượt phân tích.") from None
    row = connection.execute(
        """SELECT a.id, a.status, a.outcome, a.evidence_message_ids AS "evidenceMessageIds",
                  r.id AS "reminderId", a.question, a.error_code AS "errorCode", a.request_id
           FROM analysis_runs a LEFT JOIN reminders r ON r.analysis_run_id=a.id
           WHERE a.group_id=%s AND a.id=%s""", (group_id, run_id),
    ).fetchone()
    if row is None:
        raise not_found("Không tìm thấy lượt phân tích.")
    response.headers["X-Request-ID"] = str(row.pop("request_id"))
    return row
