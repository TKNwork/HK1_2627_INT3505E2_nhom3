"""Check Notification's wire contract using the shared Core event examples."""

import json
import unittest
from datetime import datetime, timedelta
from pathlib import Path

from pydantic import ValidationError

from worker import ReminderEvent


samples = Path(__file__).resolve().parents[1] / "samples"


def sample(kind):
    return (samples / f"reminder.{kind}.json").read_text(encoding="utf-8")


class ReminderEventTests(unittest.TestCase):
    def test_samples_describe_one_reminder_lifecycle(self):
        created, updated, cancelled = (ReminderEvent.model_validate_json(sample(kind))
                                       for kind in ("created", "updated", "cancelled"))
        events = (created, updated, cancelled)
        self.assertEqual([event.type for event in events], ["reminder.created", "reminder.updated", "reminder.cancelled"])
        self.assertEqual([event.version for event in events], [1, 2, 3])
        self.assertEqual(len({event.eventId for event in events}), 3)
        self.assertEqual(len({event.reminderId for event in events}), 1)
        self.assertEqual(len({event.groupId for event in events}), 1)
        self.assertEqual(len({tuple(event.recipientUserIds) for event in events}), 1)
        self.assertEqual(created.sendAt.utcoffset(), timedelta(hours=7))
        self.assertEqual(updated.sendAt - created.sendAt, timedelta(hours=1))
        self.assertIsNone(cancelled.sendAt)

    def test_unknown_type_is_rejected(self):
        body = json.loads(sample("created"))
        body["type"] = "reminder.deleted"
        with self.assertRaises(ValidationError):
            ReminderEvent.model_validate_json(json.dumps(body))

    def test_version_requires_a_positive_json_integer(self):
        body = json.loads(sample("created"))
        for value in (0, -1, "1", True, 1.0, 1.5):
            with self.subTest(value=value), self.assertRaises(ValidationError):
                ReminderEvent.model_validate_json(json.dumps({**body, "version": value}))

    def test_create_and_update_require_iso_datetime_with_timezone(self):
        for kind in ("created", "updated"):
            body = json.loads(sample(kind))
            for value in (None, "2026-12-02T09:45:00", 1796179500, "1796179500"):
                with self.subTest(kind=kind, value=value), self.assertRaises(ValidationError):
                    ReminderEvent.model_validate_json(json.dumps({**body, "sendAt": value}))

    def test_utc_z_is_accepted(self):
        body = json.loads(sample("created"))
        body["sendAt"] = "2026-12-02T02:45:00Z"
        event = ReminderEvent.model_validate_json(json.dumps(body))
        self.assertEqual(event.sendAt, datetime.fromisoformat("2026-12-02T02:45:00+00:00"))

    def test_cancellation_requires_explicit_null_send_at(self):
        body = json.loads(sample("cancelled"))
        with self.assertRaises(ValidationError):
            ReminderEvent.model_validate_json(json.dumps({**body, "sendAt": "2026-12-02T10:45:00+07:00"}))
        del body["sendAt"]
        with self.assertRaises(ValidationError):
            ReminderEvent.model_validate_json(json.dumps(body))

    def test_missing_fields_and_non_uuid_recipients_are_rejected(self):
        body = json.loads(sample("created"))
        for field in body:
            with self.subTest(field=field), self.assertRaises(ValidationError):
                ReminderEvent.model_validate_json(json.dumps({key: value for key, value in body.items() if key != field}))
        with self.assertRaises(ValidationError):
            ReminderEvent.model_validate_json(json.dumps({**body, "recipientUserIds": ["not-a-uuid"]}))
