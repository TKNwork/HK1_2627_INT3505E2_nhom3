-- Additive upgrade for user personal calendar and manual room reminders.
CREATE TABLE user_calendar_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id),
    group_id uuid REFERENCES groups(id),
    title text NOT NULL CHECK (length(btrim(title)) > 0),
    event_date date NOT NULL,
    event_time time NOT NULL DEFAULT '09:00',
    timezone text NOT NULL DEFAULT 'Asia/Ho_Chi_Minh' CHECK (length(btrim(timezone)) > 0),
    category text NOT NULL DEFAULT 'personal' CHECK (category IN ('personal', 'meeting', 'deadline')),
    priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('high', 'medium', 'low')),
    done boolean NOT NULL DEFAULT false,
    location text,
    note text,
    lead_minutes integer NOT NULL DEFAULT 15 CHECK (lead_minutes >= 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX user_calendar_events_user_date
    ON user_calendar_events(user_id, event_date, event_time, id);

CREATE INDEX user_calendar_events_user_group
    ON user_calendar_events(user_id, group_id)
    WHERE group_id IS NOT NULL;

ALTER TABLE reminders
    ALTER COLUMN analysis_run_id DROP NOT NULL,
    ADD COLUMN IF NOT EXISTS created_by uuid REFERENCES users(id);
