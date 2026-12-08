import json
import logging
import os
import re
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import psycopg

from links import bot_username, redeem_code

logger = logging.getLogger(__name__)


class TelegramError(Exception):
    def __init__(self, status=None, *, retry_after=None):
        super().__init__("Telegram Bot API request failed")
        self.status = status
        self.retry_after = retry_after


class TelegramBot:
    def __init__(self, token):
        if not re.fullmatch(r"[0-9]+:[A-Za-z0-9_-]+", token):
            raise ValueError("Cần TELEGRAM_BOT_TOKEN hợp lệ trong cấu hình local.")
        self.base_url = f"https://api.telegram.org/bot{token}/"

    def call(self, method, parameters, *, timeout=12):
        request = Request(self.base_url + method, data=json.dumps(parameters).encode(),
                          headers={"Content-Type": "application/json"}, method="POST")
        try:
            with urlopen(request, timeout=timeout) as response:
                data = json.load(response)
        except HTTPError as error:
            retry_after = None
            with error:
                if error.code == 429:
                    try:
                        retry_after = get_retry_after(json.loads(error.read(16_384)))
                    except (OSError, ValueError):
                        pass
            raise TelegramError(error.code, retry_after=retry_after) from None
        except (OSError, ValueError):
            raise TelegramError() from None
        if not isinstance(data, dict) or data.get("ok") is not True or "result" not in data:
            error = data if isinstance(data, dict) else {}
            raise TelegramError(error.get("error_code"), retry_after=get_retry_after(error))
        return data["result"]


def get_retry_after(data):
    parameters = data.get("parameters") if isinstance(data, dict) else None
    seconds = parameters.get("retry_after") if isinstance(parameters, dict) else None
    return seconds if type(seconds) is int and 0 < seconds <= 2_147_483_647 else None


replies = {
    "linked": "Đã liên kết Telegram với tài khoản SmartSchedule.",
    "invalid_code": "Mã liên kết không hợp lệ hoặc đã hết hạn. Hãy yêu cầu mã mới từ SmartSchedule.",
    "chat_in_use": "Telegram này đã liên kết với một tài khoản SmartSchedule khác.",
}


def handle_update(bot, update):
    message = update.get("message", {})
    chat = message.get("chat", {})
    sender = message.get("from", {})
    chat_id = chat.get("id")
    text = message.get("text", "")
    if (chat.get("type") != "private" or type(chat_id) is not int or not 0 < chat_id < 2**52
            or sender.get("id") != chat_id or sender.get("is_bot") is not False or not isinstance(text, str)):
        return
    command = text.split()
    if not command or command[0] != "/start":
        return
    result = redeem_code(command[1], chat_id) if len(command) == 2 else "invalid_code"
    try:
        bot.call("sendMessage", {"chat_id": chat_id, "text": replies[result]})
    except TelegramError:
        # Linking has already committed. A failed confirmation must not block the polling queue.
        logger.warning("Không gửi được tin xác nhận liên kết Telegram.")


def poll(bot):
    offset = 0
    while True:
        try:
            updates = bot.call("getUpdates", {"offset": offset, "timeout": 25, "allowed_updates": ["message"]},
                               timeout=35)
            for update in updates:
                handle_update(bot, update)
                offset = max(offset, update["update_id"] + 1)
        except TelegramError as error:
            if error.status in (401, 404, 409):
                raise
            logger.warning("Tạm thời không nhận được cập nhật Telegram. Đang thử lại.")
            time.sleep(3)
        except psycopg.Error:
            logger.warning("Notification DB tạm thời không khả dụng. Đang thử lại.")
            time.sleep(3)


def configured_bot():
    username = bot_username()
    bot = TelegramBot(os.environ.get("TELEGRAM_BOT_TOKEN", "").strip())
    identity = bot.call("getMe", {})
    if not isinstance(identity, dict) or str(identity.get("username", "")).casefold() != username.casefold():
        raise ValueError("TELEGRAM_BOT_USERNAME không khớp bot của token đã cấu hình.")
    return bot


def main():
    logging.basicConfig(level=logging.INFO)
    try:
        poll(configured_bot())
    except (TelegramError, ValueError) as error:
        raise SystemExit(f"Không khởi động hoặc tiếp tục được Telegram poller. {error}") from None


if __name__ == "__main__":
    main()
