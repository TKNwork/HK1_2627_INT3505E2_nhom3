"""PostgreSQL integration tests. Set RUN_NOTIFICATION_DB_TESTS=1 and DB_*."""
import json
import os
from pathlib import Path
import unittest
from unittest.mock import patch
from uuid import uuid4

import psycopg
from psycopg import sql

from database import connect
from migrate import migrate


SERVICE = Path(__file__).resolve().parents[1]


@unittest.skipUnless(os.getenv("RUN_NOTIFICATION_DB_TESTS") == "1", "requires PostgreSQL")
class DeliveryMigrationTests(unittest.TestCase):
    def setUp(self):
        name = "n01_" + uuid4().hex
        schema = sql.Identifier(name)
        with connect() as db:
            db.execute(sql.SQL("CREATE SCHEMA {}").format(schema))
        self.addCleanup(self.drop_schema, schema)
        options = patch.dict(os.environ, {"PGOPTIONS": "-c search_path=" + name})
        options.start()
        self.addCleanup(options.stop)

    def drop_schema(self, schema):
        with connect() as db:
            db.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(schema))

    def test_upgrade_preserves_existing_link(self):
        user = uuid4()
        with connect() as db:
            db.execute((SERVICE / "migrations/001_telegram_links.sql").read_text())
            db.execute("CREATE TABLE schema_migrations (version text PRIMARY KEY)")
            db.execute("INSERT INTO schema_migrations VALUES ('001_telegram_links')")
            db.execute("INSERT INTO telegram_links VALUES (%s, 'test-hash', now(), 12345, now())", (user,))
            before = db.execute("SELECT * FROM telegram_links").fetchone()
        migrate()
        migrate()
        with connect() as db:
            self.assertEqual(db.execute("SELECT * FROM telegram_links").fetchone(), before)
            versions = db.execute("SELECT version FROM schema_migrations ORDER BY version").fetchall()
            self.assertEqual([row["version"] for row in versions],
                             ["001_telegram_links", "002_reminder_deliveries", "003_telegram_delivery_attempts"])

    def test_event_identity_delivery_uniqueness_and_persistence(self):
        migrate()
        events = [json.loads((SERVICE / f"samples/reminder.{kind}.json").read_text())
                  for kind in ("created", "updated", "cancelled")]
        first = events[0]
        reminder = first["reminderId"]
        users = [first["recipientUserIds"][0], str(uuid4())]
        insert_event = """INSERT INTO applied_reminder_events
            (event_id, reminder_id, group_id, version, event_type) VALUES (%s,%s,%s,%s,%s)"""
        insert_delivery = """INSERT INTO reminder_deliveries
            (reminder_id, version, user_id, scheduled_at) VALUES (%s,1,%s,%s)"""
        with connect() as db:
            for event in events:
                db.execute(insert_event, (event["eventId"], reminder, event["groupId"],
                                          event["version"], event["type"]))
            for event_id, version in [(first["eventId"], 4), (uuid4(), 1)]:
                with self.assertRaises(psycopg.errors.UniqueViolation), db.transaction():
                    db.execute(insert_event, (event_id, reminder, first["groupId"], version, first["type"]))
            for user in users:
                db.execute(insert_delivery, (reminder, user, first["sendAt"]))
            with self.assertRaises(psycopg.errors.UniqueViolation), db.transaction():
                db.execute(insert_delivery, (reminder, users[0], first["sendAt"]))
            db.execute("""UPDATE reminder_deliveries SET status='sent', sent_at=now(), attempt_count=1
                          WHERE user_id=%s""", (users[0],))
        # A fresh worker starts with its own connection after migrations.
        migrate()
        with connect() as db:
            rows = db.execute("SELECT user_id, status FROM reminder_deliveries").fetchall()
            self.assertEqual({str(row["user_id"]): row["status"] for row in rows},
                             {users[0]: "sent", users[1]: "pending"})
            latest = db.execute("""SELECT event_type FROM applied_reminder_events
                                   WHERE reminder_id=%s ORDER BY version DESC LIMIT 1""", (reminder,)).fetchone()
            self.assertEqual(latest["event_type"], "reminder.cancelled")
