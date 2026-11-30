"""Integration tests using live HTTP and PostgreSQL with recorded Telegram replies."""

import json
import os
import secrets
import unittest
from concurrent.futures import ThreadPoolExecutor
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request, urlopen
from uuid import uuid4

from database import connect
from links import hash_code
from telegram_bot import handle_update, replies


class RecordedTelegram:
    def __init__(self):
        self.messages = []

    def call(self, method, parameters):
        if method != "sendMessage":
            raise AssertionError(f"Unexpected Telegram call: {method}")
        self.messages.append(parameters)


def request(url, body=None, headers=None):
    headers = dict(headers or {})
    data = None
    if body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(body).encode()
    try:
        response = urlopen(Request(url, data=data, headers=headers), timeout=10)
    except HTTPError as error:
        response = error
    with response:
        return response.status, json.load(response), response.headers


def private_update(code, chat_id, *, chat_type="private", sender_id=None):
    return {"message": {"text": f"/start {code}", "chat": {"id": chat_id, "type": chat_type},
                        "from": {"id": sender_id or chat_id, "is_bot": False}}}


class TelegramLinkTests(unittest.TestCase):
    def setUp(self):
        self.base = os.environ.get("NOTIFICATION_TEST_URL", "http://notification:8003") + "/internal/v1/telegram"
        self.core = os.environ.get("CORE_TEST_URL", "http://core:8000")
        self.auth = {"X-Internal-Api-Key": os.environ["NOTIFICATION_INTERNAL_API_KEY"]}
        self.bot = RecordedTelegram()
        self.user_ids = []
        self.addCleanup(self.clean_links)

    def clean_links(self):
        with connect() as connection:
            connection.execute("DELETE FROM telegram_links WHERE user_id = ANY(%s::uuid[])", (self.user_ids,))

    def user(self, *, register=False):
        user_id = str(uuid4())
        if register:
            code, user, _ = request(self.core + "/api/v1/users", {
                "displayName": "Telegram demo", "email": f"telegram-{user_id}@smartschedule.example.com",
                "password": secrets.token_urlsafe(24),
            })
            self.assertEqual(code, 201)
            user_id = user["id"]
        self.user_ids.append(user_id)
        return user_id

    def issue_code(self, user_id):
        status, payload, headers = request(self.base + "/link-codes", {"userId": user_id}, self.auth)
        self.assertEqual(status, 201)
        self.assertEqual(headers["Cache-Control"], "no-store")
        url = urlsplit(payload["deepLink"])
        self.assertEqual((url.scheme, url.netloc, url.path), ("https", "t.me", "/" + os.environ["TELEGRAM_BOT_USERNAME"]))
        return parse_qs(url.query)["start"][0]

    def status(self, user_id):
        code, payload, _ = request(self.base + f"/links/{user_id}", headers=self.auth)
        self.assertEqual(code, 200)
        return payload

    def chat_id(self):
        return 10**12 + secrets.randbelow(10**12)

    def complete(self, code, chat_id):
        handle_update(self.bot, private_update(code, chat_id))
        return self.bot.messages[-1]

    def test_two_registered_accounts_link_and_query_status(self):
        for _ in range(2):
            user_id = self.user(register=True)
            self.assertEqual(self.status(user_id), {"linked": False, "linkedAt": None})
            code, chat = self.issue_code(user_id), self.chat_id()
            self.assertEqual(self.complete(code, chat)["text"], replies["linked"])
            status = self.status(user_id)
            self.assertEqual(set(status), {"linked", "linkedAt"})
            self.assertTrue(status["linked"])
            self.assertTrue(status["linkedAt"])
            self.assertEqual(self.complete(code, chat)["chat_id"], chat)
            self.assertEqual(self.status(user_id), status)
            self.assertEqual(request(self.base + "/link-codes", {"userId": user_id}, self.auth)[0], 409)
            with connect() as connection:
                row = connection.execute("SELECT code_hash, telegram_chat_id FROM telegram_links WHERE user_id = %s",
                                         (user_id,)).fetchone()
            self.assertEqual(row, {"code_hash": hash_code(code), "telegram_chat_id": chat})

    def test_no_key_bad_key_and_invalid_user_id(self):
        user_id = self.user()
        self.assertEqual(request(self.base + "/link-codes", {"userId": user_id})[0], 401)
        self.assertEqual(request(self.base + f"/links/{user_id}", headers={"X-Internal-Api-Key": "wrong"})[0], 401)
        self.assertEqual(request(self.base + "/link-codes", {"userId": "invalid"}, self.auth)[0], 422)

    def test_old_expired_wrong_and_replayed_codes(self):
        user_id, chat = self.user(), self.chat_id()
        old = self.issue_code(user_id)
        replacement = self.issue_code(user_id)
        self.assertEqual(self.complete(old, chat)["text"], replies["invalid_code"])
        self.assertEqual(self.complete("x" * 32, chat)["text"], replies["invalid_code"])
        with connect() as connection:
            connection.execute("UPDATE telegram_links SET code_expires_at = now() - interval '1 second' WHERE user_id = %s", (user_id,))
        self.assertEqual(self.complete(replacement, chat)["text"], replies["invalid_code"])
        self.assertFalse(self.status(user_id)["linked"])
        current = self.issue_code(user_id)
        self.assertEqual(self.complete(current, chat)["text"], replies["linked"])
        self.assertEqual(self.complete(current, self.chat_id())["text"], replies["invalid_code"])

    def test_telegram_chat_cannot_be_bound_to_two_accounts(self):
        first, second, chat = self.user(), self.user(), self.chat_id()
        self.assertEqual(self.complete(self.issue_code(first), chat)["text"], replies["linked"])
        code = self.issue_code(second)
        self.assertEqual(self.complete(code, chat)["text"], replies["chat_in_use"])
        self.assertFalse(self.status(second)["linked"])
        self.assertEqual(self.complete(code, self.chat_id())["text"], replies["linked"])

    def test_only_one_chat_can_redeem_a_pending_code(self):
        user_id = self.user()
        code = self.issue_code(user_id)
        chats = [self.chat_id(), self.chat_id()]
        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(lambda chat: self.redeem_with_fresh_mock(code, chat), chats))
        self.assertCountEqual(results, [replies["linked"], replies["invalid_code"]])
        self.assertTrue(self.status(user_id)["linked"])

    def redeem_with_fresh_mock(self, code, chat_id):
        bot = RecordedTelegram()
        handle_update(bot, private_update(code, chat_id))
        return bot.messages[0]["text"]

    def test_group_or_wrong_sender_does_not_redeem_code(self):
        user_id, chat = self.user(), self.chat_id()
        code = self.issue_code(user_id)
        handle_update(self.bot, private_update(code, chat, chat_type="supergroup"))
        handle_update(self.bot, private_update(code, chat, sender_id=chat + 1))
        self.assertFalse(self.bot.messages)
        self.assertFalse(self.status(user_id)["linked"])
        self.assertEqual(self.complete(code, chat)["text"], replies["linked"])


if __name__ == "__main__":
    unittest.main()
