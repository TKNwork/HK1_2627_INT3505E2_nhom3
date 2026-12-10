"""Resolve a claimed run using the Core–AI wire contract."""
import logging
import os
from urllib.request import Request, urlopen

from . import database
from .ai_contract import AnalyzeRequest, AnalyzeResult, Outcome, validate_pair
from .analysis_queue import mark_failed

logger = logging.getLogger(__name__)
DEFAULT_LEAD_MINUTES = 15


def conversation(run):
    with database.connect() as connection:
        messages = connection.execute(
            """SELECT id, seq, text FROM messages WHERE group_id = %s AND sender_type = 'user'
               AND seq <= (SELECT max(seq) FROM messages WHERE group_id = %s AND id = ANY(%s))
               ORDER BY seq""",
            (run["group_id"], run["group_id"], [run["trigger_message_id"], run["focus_message_id"]]),
        ).fetchall()
    return AnalyzeRequest(groupId=run["group_id"], triggerMessageId=run["trigger_message_id"],
                          focusMessageId=run["focus_message_id"], messages=messages,
                          timezone=os.getenv("ANALYSIS_TIMEZONE", "Asia/Ho_Chi_Minh"))


def analyze(payload, request_id):
    url = os.getenv("AI_ANALYZE_URL", "http://ai:8001/internal/analyze")
    request = Request(url, data=payload.model_dump_json().encode(),
                      headers={"Content-Type": "application/json", "X-Request-ID": str(request_id)})
    with urlopen(request, timeout=float(os.getenv("AI_TIMEOUT_SECONDS", "15"))) as response:
        result = AnalyzeResult.model_validate_json(response.read())
    validate_pair(payload, result)
    return result


def process(run):
    try:
        result = analyze(conversation(run), run["request_id"])
    except Exception as error:
        # Log identifiers and type only. Validation errors may contain conversation text.
        logger.error("AI analysis failed runId=%s requestId=%s cause=%s",
                     run["id"], run["request_id"], type(error).__name__)
        return mark_failed("AI_ANALYSIS_FAILED")

    def apply(connection, row):
        if result.outcome == Outcome.scheduled:
            draft = result.reminder
            connection.execute(
                """INSERT INTO reminders
                   (group_id, analysis_run_id, title, starts_at, timezone, location, lead_minutes)
                   VALUES (%s, %s, %s, %s, %s, %s, %s)""",
                (row["group_id"], row["id"], draft.title, draft.startsAt, draft.timezone,
                 draft.location, DEFAULT_LEAD_MINUTES if draft.leadMinutes is None else draft.leadMinutes),
            )
        elif result.outcome == Outcome.needs_clarification:
            seq = connection.execute(
                "UPDATE groups SET last_message_seq = last_message_seq + 1 WHERE id = %s RETURNING last_message_seq",
                (row["group_id"],),
            ).fetchone()["last_message_seq"]
            connection.execute(
                """INSERT INTO messages (group_id, sender_type, text, reply_to_id, seq)
                   VALUES (%s, 'ai', %s, %s, %s)""",
                (row["group_id"], result.question, row["trigger_message_id"], seq),
            )
        connection.execute(
            """UPDATE analysis_runs SET status='completed', outcome=%s, question=%s,
               evidence_message_ids=%s, updated_at=now() WHERE id=%s""",
            (result.outcome.value, result.question, result.evidenceMessageIds, row["id"]),
        )
    return apply
