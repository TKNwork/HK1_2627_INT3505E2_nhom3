"""Unit and schema tests for legacy IANA timezone handling across Core and AI."""

import os
from pathlib import Path
import sys

import pytest

ROOT = Path(__file__).resolve().parents[1]
CORE_DIR = ROOT / "services" / "core"
if str(CORE_DIR) not in sys.path:
    sys.path.insert(0, str(CORE_DIR))

os.environ.setdefault("JWT_SECRET", "0123456789abcdef0123456789abcdef")

from app.ai_contract import AnalyzeRequest, ReminderDraft  # noqa: E402
from app.calendar import CreateCalendarEventInput, UpdateCalendarEventInput  # noqa: E402
from app.reminders import CreateReminderInput  # noqa: E402
from app.timezones import LEGACY_IANA_TIMEZONE_ALIASES, normalize_iana_timezone  # noqa: E402


def test_normalize_iana_timezone_canonicalizes_all_legacy_aliases():
    assert normalize_iana_timezone("Asia/Saigon") == "Asia/Ho_Chi_Minh"
    assert normalize_iana_timezone("  Asia/Saigon  ") == "Asia/Ho_Chi_Minh"
    assert len(LEGACY_IANA_TIMEZONE_ALIASES) == 18

    for legacy, canonical in LEGACY_IANA_TIMEZONE_ALIASES.items():
        assert normalize_iana_timezone(legacy) == canonical


def test_normalize_iana_timezone_accepts_standard_and_rejects_invalid():
    for tz_name in ("Asia/Ho_Chi_Minh", "UTC", "America/New_York", "US/Eastern"):
        assert normalize_iana_timezone(tz_name) == tz_name

    for bad_tz in ("", "   ", "Mars/Phobos"):
        with pytest.raises(ValueError):
            normalize_iana_timezone(bad_tz)


def test_calendar_and_reminder_schemas_canonicalize_asia_saigon():
    created_ev = CreateCalendarEventInput(
        title="Họp",
        date="2026-12-20",
        time="09:00",
        timezone="Asia/Saigon",
    )
    assert created_ev.timezone == "Asia/Ho_Chi_Minh"

    patched_ev = UpdateCalendarEventInput(timezone="Asia/Saigon")
    assert patched_ev.timezone == "Asia/Ho_Chi_Minh"

    created_rem = CreateReminderInput(
        title="Họp nhóm",
        startsAt="2026-12-20T09:00:00+07:00",
        timezone="Asia/Saigon",
    )
    assert created_rem.timezone == "Asia/Ho_Chi_Minh"

    for model_cls, kwargs in (
        (CreateCalendarEventInput, {"title": "Họp", "date": "2026-12-20", "timezone": "Mars/Phobos"}),
        (UpdateCalendarEventInput, {"timezone": "Mars/Phobos"}),
        (
            CreateReminderInput,
            {"title": "Họp", "startsAt": "2026-12-20T09:00:00+07:00", "timezone": "Mars/Phobos"},
        ),
    ):
        with pytest.raises(ValueError):
            model_cls(**kwargs)


def test_ai_contract_models_accept_asia_saigon():
    req = AnalyzeRequest(
        groupId="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        triggerMessageId="11111111-1111-4111-8111-111111111111",
        timezone="Asia/Saigon",
        messages=[
            {
                "id": "11111111-1111-4111-8111-111111111111",
                "seq": 1,
                "text": "Họp lúc 9h sáng mai",
            }
        ],
    )
    assert req.timezone == "Asia/Saigon"

    draft = ReminderDraft(
        title="Họp nhóm",
        startsAt="2026-12-20T09:00:00+07:00",
        timezone="Asia/Saigon",
    )
    assert draft.timezone == "Asia/Saigon"


def test_python_services_declare_tzdata_dependency():
    for rel_path in ("services/core/requirements.txt", "services/ai/requirements.txt"):
        content = (ROOT / rel_path).read_text(encoding="utf-8")
        assert any(line.strip().startswith("tzdata") for line in content.splitlines()), rel_path
