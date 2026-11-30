"""Send a single demo message to each explicitly selected SmartSchedule account."""

import argparse
import json
import sys
from datetime import UTC, datetime
from uuid import UUID

import psycopg

from database import connect
from telegram_bot import TelegramError, configured_bot

demo_message = "Tin nhắn thử SmartSchedule (issue #30). Nếu nhận được tin này, hãy xác nhận với TV4."


def send_test_messages(bot, user_ids: list[UUID]):
    with connect() as connection:
        rows = connection.execute(
            """SELECT user_id, telegram_chat_id FROM telegram_links
               WHERE user_id = ANY(%s::uuid[]) AND telegram_chat_id IS NOT NULL""",
            (user_ids,),
        ).fetchall()
    chats = {row["user_id"]: row["telegram_chat_id"] for row in rows}

    for user_id in user_ids:
        result = {"userId": str(user_id)}
        chat_id = chats.get(user_id)
        if chat_id is None:
            yield {**result, "status": "not_linked", "message": "Tài khoản chưa liên kết Telegram."}
            continue

        try:
            reply = bot.call("sendMessage", {"chat_id": chat_id, "text": demo_message})
        except TelegramError as error:
            if type(error.status) is int and 400 <= error.status < 500:
                yield {**result, "status": "telegram_rejected", "telegramStatus": error.status,
                       "message": "Telegram từ chối gửi tin."}
            else:
                yield unknown_delivery(result)
            continue

        message_id = reply.get("message_id") if isinstance(reply, dict) else None
        if type(message_id) is not int or message_id <= 0:
            yield unknown_delivery(result)
            continue
        yield {**result, "status": "accepted", "telegramMessageId": message_id,
               "acceptedAt": datetime.now(UTC).isoformat()}


def unknown_delivery(result):
    return {**result, "status": "delivery_unknown",
            "message": "Không xác định Telegram đã nhận yêu cầu gửi hay chưa. Kiểm tra chat trước khi gửi lại."}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--user-id", dest="user_ids", type=UUID, action="append", required=True,
                        help="UUID SmartSchedule. Dùng lại tùy chọn này cho mỗi tài khoản.")
    args = parser.parse_args(argv)
    if len(set(args.user_ids)) != len(args.user_ids):
        parser.error("Mỗi UUID chỉ được xuất hiện một lần.")

    try:
        bot = configured_bot()
    except (TelegramError, ValueError):
        print("Không xác minh được bot. Kiểm tra TELEGRAM_BOT_TOKEN và TELEGRAM_BOT_USERNAME trong .env.",
              file=sys.stderr)
        return 1

    exit_code = 0
    try:
        for result in send_test_messages(bot, args.user_ids):
            print(json.dumps(result, ensure_ascii=False), flush=True)
            if result["status"] != "accepted":
                exit_code = 1
    except psycopg.Error:
        print("Không đọc được liên kết Telegram từ Notification DB.", file=sys.stderr)
        return 1
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
