from datetime import datetime, timezone
from io import BytesIO
import os
import unittest
from urllib.error import HTTPError
from unittest.mock import Mock, patch
from uuid import uuid4

from database import connect
from migrate import migrate
from telegram_bot import TelegramBot, TelegramError
from telegram_delivery import MAX_ATTEMPTS, send_telegram_reminder
from worker import ReminderEvent, apply_reminder_event, deliver_if_current, list_due_deliveries


class TelegramRateLimitTests(unittest.TestCase):
    def test_reads_retry_interval_without_exposing_the_response(self):
        body = BytesIO(b'{"ok":false,"error_code":429,"parameters":{"retry_after":37}}')
        error = HTTPError("http://example.invalid", 429, "Too Many Requests", None, body)
        with patch("telegram_bot.urlopen", side_effect=error):
            with self.assertRaises(TelegramError) as failure:
                TelegramBot("123:demo").call("sendMessage", {})
        self.assertEqual(failure.exception.status, 429)
        self.assertEqual(failure.exception.retry_after, 37)


@unittest.skipUnless(os.getenv("RUN_NOTIFICATION_DB_TESTS") == "1", "requires PostgreSQL")
class TelegramDeliveryTests(unittest.TestCase):
    def setUp(self):
        schema = "n05_" + uuid4().hex
        with connect() as db:
            db.execute(f"CREATE SCHEMA {schema}")
        self.addCleanup(self.drop_schema, schema)
        options = patch.dict(os.environ, {"PGOPTIONS": "-c search_path=" + schema})
        options.start()
        self.addCleanup(options.stop)
        migrate()
        self.event = ReminderEvent(
            eventId=uuid4(), type="reminder.created", reminderId=uuid4(), groupId=uuid4(), version=1,
            sendAt=datetime(2020, 12, 2, 2, 45, tzinfo=timezone.utc),
            recipientUserIds=[uuid4()],
        )
        self.linked = self.event.recipientUserIds[0]
        self.link(self.linked, 123)
        membership = patch("telegram_delivery.is_group_member", return_value=True)
        self.membership = membership.start()
        self.addCleanup(membership.stop)
        self.bot = Mock()
        self.bot.call.return_value = {"message_id": 1}

    def drop_schema(self, schema):
        with connect() as db:
            db.execute(f"DROP SCHEMA {schema} CASCADE")

    def link(self, user_id, chat_id):
        with connect() as db:
            db.execute(
                """INSERT INTO telegram_links (user_id, code_hash, code_expires_at, telegram_chat_id, linked_at)
                   VALUES (%s, %s, now(), %s, now())""",
                (user_id, uuid4().hex, chat_id),
            )

    def delivery(self, user_id):
        with connect() as db:
            return db.execute(
                "SELECT * FROM reminder_deliveries WHERE user_id = %s AND version = 1", (user_id,),
            ).fetchone()

    def run_candidate(self, candidate):
        return deliver_if_current(candidate, lambda db, row: send_telegram_reminder(db, row, self.bot))

    def make_retry_due(self):
        with connect() as db:
            db.execute(
                """UPDATE reminder_deliveries SET next_attempt_at = clock_timestamp() - INTERVAL '1 second'
                   WHERE user_id = %s AND status = 'pending'""",
                (self.linked,),
            )

    def test_sends_only_to_linked_users_and_never_replays_success(self):
        unlinked = uuid4()
        self.event.recipientUserIds.append(unlinked)
        apply_reminder_event(self.event)
        candidates = list_due_deliveries()
        for candidate in candidates:
            self.assertTrue(self.run_candidate(candidate))

        sent = self.delivery(self.linked)
        self.assertEqual((sent["status"], sent["attempt_count"], sent["result_detail"]),
                         ("sent", 1, "telegram_accepted"))
        self.assertEqual(sent["scheduled_at"], self.event.sendAt)
        self.assertGreater(sent["sent_at"], sent["scheduled_at"])
        skipped = self.delivery(unlinked)
        self.assertEqual((skipped["status"], skipped["attempt_count"], skipped["result_detail"]),
                         ("skipped", 0, "not_linked"))
        self.assertIsNone(skipped["sent_at"])
        method, payload = self.bot.call.call_args.args
        self.assertEqual((method, payload["chat_id"]), ("sendMessage", 123))
        self.assertIn("09:45 02/12/2020", payload["text"])
        self.assertIn(str(self.event.reminderId), payload["text"])

        self.assertEqual(apply_reminder_event(self.event), "replay")
        self.assertEqual(list_due_deliveries(), [])
        for candidate in candidates:
            self.assertFalse(self.run_candidate(candidate))
        self.bot.call.assert_called_once()

    def test_cancels_only_the_departed_member_without_resending(self):
        departed = uuid4()
        self.link(departed, 456)
        self.event.recipientUserIds.append(departed)
        apply_reminder_event(self.event)
        self.membership.side_effect = lambda group_id, user_id: user_id != departed

        candidates = list_due_deliveries()
        for candidate in candidates:
            self.assertTrue(self.run_candidate(candidate))

        removed = self.delivery(departed)
        self.assertEqual((removed["status"], removed["attempt_count"], removed["result_detail"]),
                         ("cancelled", 0, "membership_removed"))
        self.assertEqual(self.delivery(self.linked)["status"], "sent")
        self.assertEqual(self.bot.call.call_args.args[1]["chat_id"], 123)
        for candidate in candidates:
            self.assertFalse(self.run_candidate(candidate))
        self.bot.call.assert_called_once()

    def test_retries_when_core_membership_is_unavailable(self):
        apply_reminder_event(self.event)
        candidate, = list_due_deliveries()
        self.membership.side_effect = [OSError("Core unavailable"), True]
        self.assertTrue(self.run_candidate(candidate))
        result = self.delivery(self.linked)
        self.assertEqual((result["status"], result["attempt_count"], result["result_detail"]),
                         ("pending", 0, "membership_check_unavailable"))
        self.bot.call.assert_not_called()
        self.assertFalse(self.run_candidate(candidate))
        self.make_retry_due()
        self.assertTrue(self.run_candidate(candidate))
        self.assertEqual(self.delivery(self.linked)["status"], "sent")
        self.bot.call.assert_called_once()

    def test_rate_limit_uses_delayed_retry_and_stops_at_limit(self):
        self.bot.call.side_effect = TelegramError(429, retry_after=75)
        apply_reminder_event(self.event)
        candidate, = list_due_deliveries()
        before = datetime.now(timezone.utc)
        self.assertTrue(self.run_candidate(candidate))
        delivery = self.delivery(self.linked)
        self.assertGreaterEqual((delivery["next_attempt_at"] - before).total_seconds(), 75)
        self.assertEqual(delivery["scheduled_at"], self.event.sendAt)
        self.assertEqual(list_due_deliveries(), [])
        self.assertFalse(self.run_candidate(candidate))

        for _ in range(MAX_ATTEMPTS - 1):
            self.make_retry_due()
            self.assertTrue(self.run_candidate(candidate))
        delivery = self.delivery(self.linked)
        self.assertEqual((delivery["status"], delivery["attempt_count"], delivery["result_detail"]),
                         ("failed", MAX_ATTEMPTS, "telegram_retry_exhausted"))
        self.assertIsNone(delivery["next_attempt_at"])
        self.assertFalse(self.run_candidate(candidate))
        self.assertEqual(self.bot.call.call_count, MAX_ATTEMPTS)

    def test_successful_retry_preserves_original_scheduled_time(self):
        self.bot.call.side_effect = [TelegramError(429), {"message_id": 2}]
        apply_reminder_event(self.event)
        candidate, = list_due_deliveries()
        self.assertTrue(self.run_candidate(candidate))
        self.make_retry_due()
        self.assertTrue(self.run_candidate(candidate))
        delivery = self.delivery(self.linked)
        self.assertEqual((delivery["status"], delivery["attempt_count"]), ("sent", 2))
        self.assertEqual(delivery["scheduled_at"], self.event.sendAt)
        self.assertIsNotNone(delivery["sent_at"])
        self.assertIsNone(delivery["next_attempt_at"])
        self.assertFalse(self.run_candidate(candidate))
        self.assertEqual(self.bot.call.call_count, 2)

    def test_rechecks_version_before_retry_and_can_send_new_version(self):
        self.bot.call.side_effect = [TelegramError(429), {"message_id": 2}]
        apply_reminder_event(self.event)
        candidate, = list_due_deliveries()
        self.run_candidate(candidate)
        self.make_retry_due()
        update = self.event.model_copy(update={"eventId": uuid4(), "type": "reminder.updated", "version": 2})
        apply_reminder_event(update)
        self.assertFalse(self.run_candidate(candidate))
        old = self.delivery(self.linked)
        self.assertEqual((old["status"], old["attempt_count"]), ("cancelled", 1))
        self.assertIsNone(old["next_attempt_at"])

        updated, = list_due_deliveries()
        self.assertEqual(updated["version"], 2)
        self.assertTrue(self.run_candidate(updated))
        self.assertEqual(self.bot.call.call_count, 2)

    def test_permanent_failure_does_not_block_the_next_user(self):
        other_user = uuid4()
        self.link(other_user, 456)
        self.event.recipientUserIds.append(other_user)

        def reply(method, data):
            if data["chat_id"] == 123:
                raise TelegramError(403)
            return {"message_id": 3}

        self.bot.call.side_effect = reply
        apply_reminder_event(self.event)
        for candidate in list_due_deliveries():
            self.run_candidate(candidate)
        failed = self.delivery(self.linked)
        self.assertEqual((failed["status"], failed["attempt_count"], failed["result_detail"]),
                         ("failed", 1, "telegram_rejected_403"))
        self.assertEqual(self.delivery(other_user)["status"], "sent")
        self.assertEqual(list_due_deliveries(), [])

    def test_timeout_is_recorded_without_automatic_resend(self):
        self.bot.call.side_effect = TelegramError()
        apply_reminder_event(self.event)
        candidate, = list_due_deliveries()
        self.assertTrue(self.run_candidate(candidate))
        delivery = self.delivery(self.linked)
        self.assertEqual((delivery["status"], delivery["attempt_count"], delivery["result_detail"]),
                         ("unknown", 1, "telegram_result_unknown"))
        self.assertFalse(self.run_candidate(candidate))
        self.bot.call.assert_called_once()

    def test_interrupted_attempt_is_recovered_without_resend(self):
        apply_reminder_event(self.event)
        candidate, = list_due_deliveries()

        def confirm_send(method, payload):
            with connect() as db:
                locked = not db.execute(
                    "SELECT pg_try_advisory_xact_lock(hashtextextended(%s, 0)) AS acquired",
                    (str(self.event.reminderId),),
                ).fetchone()["acquired"]
            self.assertTrue(locked)
            self.assertEqual(self.delivery(self.linked)["status"], "sending")
            return {"message_id": 4}

        self.bot.call.side_effect = confirm_send
        with patch("telegram_delivery.save_result", side_effect=RuntimeError("simulated interruption")):
            with self.assertRaisesRegex(RuntimeError, "simulated interruption"):
                self.run_candidate(candidate)
        self.assertEqual(list_due_deliveries(), [candidate])
        self.assertFalse(self.run_candidate(candidate))
        recovered = self.delivery(self.linked)
        self.assertEqual((recovered["status"], recovered["attempt_count"], recovered["result_detail"]),
                         ("unknown", 1, "worker_interrupted"))
        self.assertEqual(list_due_deliveries(), [])
        self.bot.call.assert_called_once()
