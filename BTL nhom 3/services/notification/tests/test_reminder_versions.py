"""Version and replay regression tests against Notification's PostgreSQL schema."""
import os
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from pathlib import Path
from threading import Barrier
from unittest.mock import Mock, patch
from uuid import uuid4

from database import connect
from migrate import migrate
from worker import ReminderEvent, apply_reminder_event, deliver_if_current, list_due_deliveries, process_entry


SAMPLES = Path(__file__).resolve().parents[1] / "samples"


def event(kind):
    return ReminderEvent.model_validate_json((SAMPLES / f"reminder.{kind}.json").read_bytes())


@unittest.skipUnless(os.getenv("RUN_NOTIFICATION_DB_TESTS") == "1", "requires PostgreSQL")
class ReminderVersionsTests(unittest.TestCase):
    def setUp(self):
        schema = "n03_" + uuid4().hex
        with connect() as db:
            db.execute(f"CREATE SCHEMA {schema}")
        self.addCleanup(self.drop_schema, schema)
        options = patch.dict(os.environ, {"PGOPTIONS": "-c search_path=" + schema})
        options.start()
        self.addCleanup(options.stop)
        migrate()

    def drop_schema(self, schema):
        with connect() as db:
            db.execute(f"DROP SCHEMA {schema} CASCADE")

    def deliveries(self):
        with connect() as db:
            return db.execute(
                "SELECT version, user_id, scheduled_at, status FROM reminder_deliveries ORDER BY version, user_id",
            ).fetchall()

    def test_replay_and_concurrent_workers_keep_one_delivery_per_user(self):
        created = event("created")
        created.recipientUserIds.append(uuid4())
        barrier = Barrier(2)

        def consume():
            barrier.wait(timeout=5)
            return apply_reminder_event(created)

        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(consume)
            second = pool.submit(consume)
            self.assertCountEqual([first.result(), second.result()], ["applied", "replay"])
        initial = self.deliveries()
        self.assertEqual(len(initial), 2)
        self.assertEqual(apply_reminder_event(created), "replay")
        self.assertEqual(self.deliveries(), initial)
        other = created.model_copy(update={"eventId": uuid4(), "reminderId": uuid4()})
        self.assertEqual(apply_reminder_event(other), "applied")
        self.assertEqual(len(self.deliveries()), 4)

    def test_newer_then_older_and_conflict_leave_original_version_untouched(self):
        updated = event("updated")
        self.assertEqual(apply_reminder_event(updated), "applied")
        self.assertEqual(apply_reminder_event(event("created")), "stale")
        competing = updated.model_copy(update={"eventId": uuid4()})
        queue = Mock()
        with self.assertLogs("worker", level="WARNING") as log:
            process_entry(queue, b"123-0", {b"payload": competing.model_dump_json().encode()})
        self.assertIn(f"reminder_id={updated.reminderId} version=2", log.output[0])
        queue.xack.assert_called_once()
        self.assertEqual([(row["version"], row["scheduled_at"], row["status"]) for row in self.deliveries()],
                         [(2, updated.sendAt, "pending")])

    def test_update_and_cancel_preserve_sent_and_cancel_removed_recipients(self):
        created, updated, cancelled = (event(kind) for kind in ("created", "updated", "cancelled"))
        sent_user, removed_user = uuid4(), uuid4()
        created.recipientUserIds.extend([sent_user, removed_user])
        for item in (created, updated, cancelled):
            self.assertEqual(apply_reminder_event(item), "applied")
            if item is created:
                with connect() as db:
                    db.execute("UPDATE reminder_deliveries SET status='sent', sent_at=now() WHERE user_id=%s",
                               (sent_user,))
        rows = self.deliveries()
        self.assertEqual(len(rows), 4)
        self.assertEqual({row["status"] for row in rows if row["user_id"] == sent_user}, {"sent"})
        self.assertEqual({row["status"] for row in rows if row["user_id"] == removed_user}, {"cancelled"})
        self.assertFalse(any(row["status"] == "pending" for row in rows))
        with connect() as db:
            record = db.execute("SELECT version, event_type FROM applied_reminder_events ORDER BY version DESC LIMIT 1").fetchone()
        self.assertEqual(record, {"version": 3, "event_type": "reminder.cancelled"})

    def test_update_rechecks_an_old_candidate_already_selected_by_sender(self):
        created = event("created")
        updated = event("updated")
        created.sendAt = created.sendAt.replace(year=2020)
        updated.sendAt = updated.sendAt.replace(year=2020)
        apply_reminder_event(created)
        old_candidate, = list_due_deliveries()
        apply_reminder_event(updated)
        bot = Mock()

        self.assertFalse(deliver_if_current(old_candidate, bot))
        bot.assert_not_called()
        candidate, = list_due_deliveries()
        self.assertEqual(candidate["version"], 2)
        self.assertEqual(candidate["scheduled_at"], updated.sendAt)
        self.assertEqual(updated.sendAt - created.sendAt, timedelta(hours=1))
        self.assertEqual([row["status"] for row in self.deliveries()], ["cancelled", "pending"])

    def test_cancel_before_due_and_replay_never_call_bot(self):
        created, cancelled = event("created"), event("cancelled")
        created.recipientUserIds.append(uuid4())
        with connect() as db:
            created.sendAt = db.execute(
                "SELECT now() + interval '3 seconds' AS due",
            ).fetchone()["due"]
        apply_reminder_event(created)
        self.assertEqual(list_due_deliveries(), [])
        candidate = {"reminder_id": created.reminderId, "version": created.version,
                     "user_id": created.recipientUserIds[-1]}
        bot = Mock()
        self.assertFalse(deliver_if_current(candidate, bot))
        self.assertEqual(apply_reminder_event(cancelled), "applied")
        with connect() as db:
            db.execute("SELECT pg_sleep(GREATEST(0, EXTRACT(EPOCH FROM (%s - clock_timestamp()))))",
                       (created.sendAt,))

        self.assertEqual(apply_reminder_event(created), "replay")
        self.assertEqual(list_due_deliveries(), [])
        self.assertFalse(deliver_if_current(candidate, bot))
        bot.assert_not_called()
        self.assertEqual([row["status"] for row in self.deliveries()], ["cancelled", "cancelled"])

    def test_send_holds_version_lock_and_sent_history_survives_cancel(self):
        created, cancelled = event("created"), event("cancelled")
        created.sendAt = created.sendAt.replace(year=2020)
        apply_reminder_event(created)
        candidate, = list_due_deliveries()
        bot = Mock()

        def send(connection, delivery):
            with connect() as contender:
                acquired = contender.execute(
                    "SELECT pg_try_advisory_xact_lock(hashtextextended(%s, 0)) AS acquired",
                    (str(created.reminderId),),
                ).fetchone()["acquired"]
            self.assertFalse(acquired)
            bot(delivery["user_id"])
            connection.execute(
                """UPDATE reminder_deliveries SET status='sent', sent_at=now(), attempt_count=1
                   WHERE reminder_id=%s AND version=%s AND user_id=%s""",
                (delivery["reminder_id"], delivery["version"], delivery["user_id"]),
            )

        self.assertTrue(deliver_if_current(candidate, send))
        self.assertEqual(apply_reminder_event(cancelled), "applied")
        self.assertFalse(deliver_if_current(candidate, send))
        bot.assert_called_once_with(candidate["user_id"])
        self.assertEqual([row["status"] for row in self.deliveries()], ["sent"])
