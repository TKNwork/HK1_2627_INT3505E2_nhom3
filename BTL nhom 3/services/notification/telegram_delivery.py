import json
import os
from datetime import timedelta, timezone
from urllib.request import Request, urlopen

from telegram_bot import TelegramError

MAX_ATTEMPTS = 3
LOCAL_TIME = timezone(timedelta(hours=7))


def save_result(connection, delivery, status, detail, *, retry_in=None):
    connection.execute(
        """UPDATE reminder_deliveries
           SET status = %s, result_detail = %s,
               next_attempt_at = clock_timestamp() + %s::integer * INTERVAL '1 second',
               sent_at = CASE WHEN %s = 'sent' THEN clock_timestamp() ELSE NULL END
           WHERE reminder_id = %s AND version = %s AND user_id = %s""",
        (status, detail, retry_in, status, delivery["reminder_id"], delivery["version"], delivery["user_id"]),
    )


def is_group_member(group_id, user_id):
    base_url = os.environ.get("CORE_INTERNAL_URL", "http://core:8000").rstrip("/")
    key = os.environ.get("NOTIFICATION_INTERNAL_API_KEY", "")
    if not key:
        raise OSError("Notification internal API key is missing")
    request = Request(
        f"{base_url}/internal/v1/groups/{group_id}/members/{user_id}",
        headers={"X-Internal-Api-Key": key},
    )
    with urlopen(request, timeout=2) as response:
        payload = json.load(response)
    member = payload.get("member") if isinstance(payload, dict) else None
    if type(member) is not bool:
        raise ValueError("Invalid Core membership response")
    return member


def send_telegram_reminder(connection, delivery, bot):
    link = connection.execute(
        "SELECT telegram_chat_id FROM telegram_links WHERE user_id = %s AND linked_at IS NOT NULL",
        (delivery["user_id"],),
    ).fetchone()
    if link is None:
        save_result(connection, delivery, "skipped", "not_linked")
        return

    try:
        member = is_group_member(delivery["group_id"], delivery["user_id"])
    except (OSError, ValueError):
        save_result(connection, delivery, "pending", "membership_check_unavailable", retry_in=30)
        return
    if not member:
        save_result(connection, delivery, "cancelled", "membership_removed")
        return

    attempt = delivery["attempt_count"] + 1
    connection.execute(
        """UPDATE reminder_deliveries
           SET status = 'sending', attempt_count = %s, next_attempt_at = NULL, result_detail = NULL
           WHERE reminder_id = %s AND version = %s AND user_id = %s""",
        (attempt, delivery["reminder_id"], delivery["version"], delivery["user_id"]),
    )
    # Persist the attempt while the worker still holds the session-level reminder lock.
    connection.commit()

    scheduled = delivery["scheduled_at"].astimezone(LOCAL_TIME)
    message = (
        "SmartSchedule · Nhắc lịch nhóm\n"
        f"Giờ nhắc: {scheduled:%H:%M %d/%m/%Y} (UTC+07:00)\n"
        f"Phòng: {delivery['group_id']}\n"
        f"Mã lịch: {delivery['reminder_id']}"
    )
    try:
        result = bot.call("sendMessage", {"chat_id": link["telegram_chat_id"], "text": message})
    except TelegramError as error:
        if error.status == 429 and attempt < MAX_ATTEMPTS:
            retry_in = max(error.retry_after or 0, 5 * 2 ** (attempt - 1))
            save_result(connection, delivery, "pending", "telegram_rate_limited", retry_in=retry_in)
        elif error.status == 429:
            save_result(connection, delivery, "failed", "telegram_retry_exhausted")
        elif type(error.status) is int and 400 <= error.status < 500 and error.status != 408:
            save_result(connection, delivery, "failed", f"telegram_rejected_{error.status}")
        else:
            save_result(connection, delivery, "unknown", "telegram_result_unknown")
        return

    message_id = result.get("message_id") if isinstance(result, dict) else None
    if type(message_id) is int and message_id > 0:
        save_result(connection, delivery, "sent", "telegram_accepted")
    else:
        save_result(connection, delivery, "unknown", "telegram_result_unknown")
