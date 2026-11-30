"""Exercise the CLI with Notification PostgreSQL and a mocked Telegram transport."""

import io
import json
import secrets
import unittest
from contextlib import redirect_stderr, redirect_stdout
from unittest.mock import Mock, call, patch
from uuid import uuid4

from database import connect
from send_test_message import demo_message, main
from telegram_bot import TelegramError


class SendTestMessageTests(unittest.TestCase):
    def setUp(self):
        self.users = []
        self.addCleanup(self.clean_links)

    def clean_links(self):
        with connect() as connection:
            connection.execute("DELETE FROM telegram_links WHERE user_id = ANY(%s::uuid[])", (self.users,))

    def add_account(self, *, linked=True):
        user_id = uuid4()
        self.users.append(user_id)
        chat_id = 10**12 + secrets.randbelow(10**12) if linked else None
        with connect() as connection:
            connection.execute(
                """INSERT INTO telegram_links (user_id, code_hash, code_expires_at, telegram_chat_id, linked_at)
                   VALUES (%s, %s, now(), %s, CASE WHEN %s::bigint IS NULL THEN NULL ELSE now() END)""",
                (user_id, uuid4().hex, chat_id, chat_id),
            )
        return user_id, chat_id

    def run_cli(self, bot, *user_ids):
        args = [value for user_id in user_ids for value in ("--user-id", str(user_id))]
        output = io.StringIO()
        with patch("send_test_message.configured_bot", return_value=bot), redirect_stdout(output):
            exit_code = main(args)
        return exit_code, [json.loads(line) for line in output.getvalue().splitlines()]

    def test_sends_one_message_to_each_linked_account(self):
        owner, owner_chat = self.add_account()
        member, member_chat = self.add_account()
        bot = Mock()
        bot.call.side_effect = [{"message_id": 101, "chat": {"id": owner_chat}},
                                {"message_id": 102, "chat": {"id": member_chat}}]
        exit_code, results = self.run_cli(bot, owner, member)
        self.assertEqual(exit_code, 0)
        self.assertEqual([row["userId"] for row in results], [str(owner), str(member)])
        self.assertEqual([row["status"] for row in results], ["accepted", "accepted"])
        self.assertEqual([row["telegramMessageId"] for row in results], [101, 102])
        for row in results:
            self.assertEqual(set(row), {"userId", "status", "telegramMessageId", "acceptedAt"})
            self.assertTrue(row["acceptedAt"].endswith("+00:00"))
        self.assertEqual(bot.call.call_args_list, [
            call("sendMessage", {"chat_id": owner_chat, "text": demo_message}),
            call("sendMessage", {"chat_id": member_chat, "text": demo_message}),
        ])

    def test_pending_and_unknown_accounts_do_not_send(self):
        pending, _ = self.add_account(linked=False)
        unknown = uuid4()
        bot = Mock()
        exit_code, results = self.run_cli(bot, pending, unknown)
        self.assertEqual(exit_code, 1)
        self.assertEqual([row["userId"] for row in results], [str(pending), str(unknown)])
        self.assertEqual([row["status"] for row in results], ["not_linked", "not_linked"])
        bot.call.assert_not_called()

    def test_reports_telegram_rejection_and_sends_to_other_account(self):
        first, _ = self.add_account()
        second, _ = self.add_account()
        bot = Mock()
        bot.call.side_effect = [TelegramError(403), {"message_id": 102}]
        exit_code, results = self.run_cli(bot, first, second)
        self.assertEqual(exit_code, 1)
        self.assertEqual([row["status"] for row in results], ["telegram_rejected", "accepted"])
        self.assertEqual(results[0]["telegramStatus"], 403)
        self.assertNotIn("telegramMessageId", results[0])
        self.assertEqual(results[1]["telegramMessageId"], 102)
        self.assertEqual(bot.call.call_count, 2)

    def test_does_not_retry_when_delivery_is_uncertain(self):
        user_id, _ = self.add_account()
        for reply in (TelegramError(), TelegramError(502), {"message_id": None}):
            with self.subTest(reply=reply):
                bot = Mock()
                bot.call.side_effect = [reply]
                exit_code, results = self.run_cli(bot, user_id)
                self.assertEqual(exit_code, 1)
                self.assertEqual(results[0]["status"], "delivery_unknown")
                self.assertNotIn("telegramMessageId", results[0])
                bot.call.assert_called_once()

    def test_rejects_duplicate_uuid_before_opening_telegram_connection(self):
        user_id = str(uuid4())
        with patch("send_test_message.configured_bot") as configured, redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit) as error:
                main(["--user-id", user_id, "--user-id", user_id])
        self.assertEqual(error.exception.code, 2)
        configured.assert_not_called()
