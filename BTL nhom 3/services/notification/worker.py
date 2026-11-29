import argparse
import os
import sys
from typing import Literal
from uuid import UUID

import psycopg
from pydantic import AwareDatetime, BaseModel, ConfigDict, PositiveInt, model_validator
from redis import Redis


class ReminderEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")

    eventId: UUID
    type: Literal["reminder.created", "reminder.updated", "reminder.cancelled"]
    reminderId: UUID
    groupId: UUID
    version: PositiveInt
    sendAt: AwareDatetime | None
    recipientUserIds: list[UUID]

    @model_validator(mode="after")
    def check_schedule(self):
        if (self.type == "reminder.cancelled") != (self.sendAt is None):
            raise ValueError("sendAt must be null only for cancellation")
        return self


def check_dependencies():
    with psycopg.connect(
        host=os.environ["DB_HOST"], dbname=os.environ["DB_NAME"],
        user=os.environ["DB_USER"], password=os.environ["DB_PASSWORD"], connect_timeout=3,
    ) as connection:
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
