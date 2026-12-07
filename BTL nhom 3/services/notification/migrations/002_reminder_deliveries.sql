CREATE TABLE applied_reminder_events (
    event_id uuid PRIMARY KEY,
    reminder_id uuid NOT NULL,
    group_id uuid NOT NULL,
    version integer NOT NULL CHECK (version >= 1),
    event_type text NOT NULL CHECK (event_type IN
        ('reminder.created', 'reminder.updated', 'reminder.cancelled')),
    applied_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (reminder_id, version)
);

CREATE TABLE reminder_deliveries (
    reminder_id uuid NOT NULL,
    version integer NOT NULL,
    user_id uuid NOT NULL,
    scheduled_at timestamptz NOT NULL,
    status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'sent', 'skipped', 'cancelled', 'failed')),
    sent_at timestamptz,
    attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    result_detail text,
    PRIMARY KEY (reminder_id, version, user_id),
    FOREIGN KEY (reminder_id, version) REFERENCES applied_reminder_events (reminder_id, version),
    CHECK ((status = 'sent') = (sent_at IS NOT NULL))
);

CREATE INDEX reminder_deliveries_pending_time ON reminder_deliveries (scheduled_at)
    WHERE status = 'pending';
