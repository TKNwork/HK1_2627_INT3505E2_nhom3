import argparse
import logging
import os
import sys
from datetime import datetime
from time import sleep
from typing import Annotated, Literal
from uuid import UUID, uuid4

from psycopg import OperationalError
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator
from redis import Redis
from redis.exceptions import RedisError, ResponseError

from database import connect

STREAM = "smartschedule:reminders"
GROUP = "notification"
CLAIM_IDLE_MS = 30_000
LOGGER = logging.getLogger(__name__)


class ReminderEvent(BaseModel):
    """Hợp đồng Core–Notification nằm trong REMINDER_EVENT_CONTRACT.md cạnh file này.

    Core phát bản đã commit với version đã lưu và danh sách thành viên tại
    thời điểm lưu. Khi phát lại, giữ nguyên eventId và payload. Core tính
    sendAt từ startsAt và leadMinutes đã lưu. Bản hủy có sendAt là null.
    Consumer đối chiếu eventId và version theo reminderId. Khi hủy, áp dụng
    theo reminderId và version cho các lượt chưa gửi.
    """

    model_config = ConfigDict(extra="forbid")

    eventId: UUID
    type: Literal["reminder.created", "reminder.updated", "reminder.cancelled"]
    reminderId: UUID
    groupId: UUID
    version: Annotated[int, Field(strict=True, ge=1)]
    sendAt: AwareDatetime | None
    recipientUserIds: list[UUID]

    @field_validator("sendAt", mode="before")
    @classmethod
    def parse_send_at(cls, value):
        if value is None or isinstance(value, datetime):
            return value
        if not isinstance(value, str):
            raise ValueError("sendAt must be an ISO 8601 datetime string or null")
        return datetime.fromisoformat(value)

    @model_validator(mode="after")
    def check_schedule(self):
        if (self.type == "reminder.cancelled") != (self.sendAt is None):
            raise ValueError("sendAt must be null only for cancellation")
        return self


def lock_reminder(connection, reminder_id):
    connection.execute(
        "SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))",
        (str(reminder_id),),
    )


def apply_reminder_event(event: ReminderEvent) -> str:
    """Serialize version changes per reminder and commit them with the delivery changes."""
    with connect() as connection:
        lock_reminder(connection, event.reminderId)
        if connection.execute(
            "SELECT 1 FROM applied_reminder_events WHERE event_id = %s", (event.eventId,),
        ).fetchone():
            return "replay"

        latest = connection.execute(
            """SELECT version FROM applied_reminder_events
               WHERE reminder_id = %s ORDER BY version DESC LIMIT 1""",
            (event.reminderId,),
        ).fetchone()
        if latest and event.version <= latest["version"]:
            return "version_conflict" if event.version == latest["version"] else "stale"

        inserted = connection.execute(
            """INSERT INTO applied_reminder_events
               (event_id, reminder_id, version, group_id, event_type)
               VALUES (%s, %s, %s, %s, %s)
               ON CONFLICT (event_id) DO NOTHING RETURNING event_id""",
            (event.eventId, event.reminderId, event.version, event.groupId, event.type),
        ).fetchone()
        if not inserted:
            return "replay"

        connection.execute(
            """UPDATE reminder_deliveries SET status = 'cancelled'
               WHERE reminder_id = %s AND version < %s AND status IN ('pending', 'failed')""",
            (event.reminderId, event.version),
        )
        if event.sendAt is not None:
            with connection.cursor() as cursor:
                cursor.executemany(
                    """INSERT INTO reminder_deliveries (reminder_id, version, user_id, scheduled_at)
                       VALUES (%s, %s, %s, %s)""",
                    [(event.reminderId, event.version, user_id, event.sendAt)
                     for user_id in dict.fromkeys(event.recipientUserIds)],
                )
        return "applied"


def list_due_deliveries(limit=100):
    """List candidates using the PostgreSQL clock. Recheck each candidate before sending."""
    with connect() as connection:
        return connection.execute(
            """SELECT reminder_id, version, user_id, scheduled_at
               FROM reminder_deliveries
               WHERE status = 'pending' AND scheduled_at <= now()
               ORDER BY scheduled_at, reminder_id, version, user_id LIMIT %s""",
            (limit,),
        ).fetchall()


def deliver_if_current(candidate, deliver) -> bool:
    """Call the sender only for a due, pending delivery of the current version.

    The sender receives the connection and locked delivery row. It performs one
    attempt and persists its result on that connection without committing it.
    Keep the reminder lock until the attempt and its database update are complete.
    """
    reminder_id = candidate["reminder_id"]
    with connect() as connection:
        lock_reminder(connection, reminder_id)
        delivery = connection.execute(
            """SELECT d.* FROM reminder_deliveries d
               WHERE d.reminder_id = %s AND d.version = %s AND d.user_id = %s
                 AND d.status = 'pending' AND d.scheduled_at <= statement_timestamp()
                 AND d.version = (
                     SELECT CASE WHEN event_type <> 'reminder.cancelled' THEN version END
                     FROM applied_reminder_events WHERE reminder_id = d.reminder_id
                     ORDER BY version DESC LIMIT 1
                 )
               FOR UPDATE OF d""",
            (reminder_id, candidate["version"], candidate["user_id"]),
        ).fetchone()
        if delivery is None:
            return False
        deliver(connection, delivery)
    return True


def ensure_group(queue):
    try:
        queue.xgroup_create(STREAM, GROUP, id="0-0", mkstream=True)
    except ResponseError as error:
        if "BUSYGROUP" not in str(error):
            raise


def process_entry(queue, entry_id, fields):
    try:
        event = ReminderEvent.model_validate_json(fields.get(b"payload"))
    except ValidationError as error:
        details = [(item["loc"], item["type"]) for item in error.errors(include_input=False)]
        LOGGER.warning("Rejected stream_id=%s validation=%s", entry_id, details)
    else:
        outcome = apply_reminder_event(event)
        level = logging.WARNING if outcome == "version_conflict" else logging.INFO
        LOGGER.log(level, "%s stream_id=%s event_id=%s reminder_id=%s version=%s send_at=%s",
                   outcome, entry_id, event.eventId, event.reminderId, event.version, event.sendAt)
    queue.xack(STREAM, GROUP, entry_id)


def consume(queue, consumer):
    while True:
        try:
            ensure_group(queue)
            cursor = "0-0"
            while True:
                cursor, recovered, _ = queue.xautoclaim(
                    STREAM, GROUP, consumer, CLAIM_IDLE_MS, start_id=cursor, count=10,
                )
                for entry_id, fields in recovered:
                    process_entry(queue, entry_id, fields)
                for _, entries in queue.xreadgroup(
                    GROUP, consumer, {STREAM: ">"}, count=10, block=1000,
                ):
                    for entry_id, fields in entries:
                        process_entry(queue, entry_id, fields)
        except (RedisError, OperationalError):
            LOGGER.exception("Notification worker will reconnect and recover unacknowledged entries")
            sleep(2)


def check_dependencies():
    with connect() as connection:
        connection.execute("SELECT 1")
    with Redis.from_url(os.environ["REDIS_URL"], socket_timeout=3, socket_connect_timeout=3) as queue:
        queue.ping()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Consume reminder events, validate JSON, or check dependencies.")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--validate-event", action="store_true")
    modes.add_argument("--consume", action="store_true")
    args = parser.parse_args()
    if args.validate_event:
        event = ReminderEvent.model_validate_json(sys.stdin.buffer.read())
        print(f"Valid {event.type} event {event.eventId}, version {event.version}")
    elif args.consume:
        logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
        with Redis.from_url(os.environ["REDIS_URL"], socket_timeout=5, socket_connect_timeout=3) as queue:
            consume(queue, f"notification-{uuid4()}")
    else:
        check_dependencies()
        print("Notification DB and Redis are ready")
