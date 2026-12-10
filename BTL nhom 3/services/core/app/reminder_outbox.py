"""Forward committed reminder versions to the Notification Redis Stream."""
import json
import logging
import os
import time

from psycopg import OperationalError
from redis import Redis
from redis.exceptions import RedisError

from .database import connect

STREAM = "smartschedule:reminders"
logger = logging.getLogger(__name__)


def publish_one(connection, queue):
    with connection.transaction():
        row = connection.execute(
            """SELECT event_id, payload FROM reminder_outbox o
               WHERE published_at IS NULL AND NOT EXISTS (
                   SELECT 1 FROM reminder_outbox older WHERE older.reminder_id=o.reminder_id
                   AND older.version < o.version AND older.published_at IS NULL)
               ORDER BY created_at, event_id LIMIT 1 FOR UPDATE OF o SKIP LOCKED"""
        ).fetchone()
        if row is None:
            return False
        queue.xadd(STREAM, {"payload": json.dumps(row["payload"], separators=(",", ":"))})
        connection.execute("UPDATE reminder_outbox SET published_at=now() WHERE event_id=%s", (row["event_id"],))
    logger.info("Published reminder eventId=%s", row["event_id"])
    return True


def main():
    logging.basicConfig(level=logging.INFO)
    with Redis.from_url(os.getenv("REDIS_URL", "redis://redis:6379/0"), socket_connect_timeout=2,
                        socket_timeout=2) as queue:
        while True:
            try:
                with connect() as connection:
                    while publish_one(connection, queue):
                        pass
            except (OperationalError, RedisError) as exc:
                logger.warning("Reminder publication deferred (%s)", type(exc).__name__)
            time.sleep(1)


if __name__ == "__main__":
    main()
