import argparse
import os
import sys
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator, model_validator
from redis import Redis

from database import connect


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


def check_dependencies():
    with connect() as connection:
        connection.execute("SELECT 1")
    with Redis.from_url(os.environ["REDIS_URL"], socket_timeout=3, socket_connect_timeout=3) as queue:
        queue.ping()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Check Notification dependencies or validate an event from stdin.")
    parser.add_argument("--validate-event", action="store_true")
    args = parser.parse_args()
    if args.validate_event:
        event = ReminderEvent.model_validate_json(sys.stdin.buffer.read())
        print(f"Valid {event.type} event {event.eventId}, version {event.version}")
    else:
        check_dependencies()
        print("Notification DB and Redis are ready")
