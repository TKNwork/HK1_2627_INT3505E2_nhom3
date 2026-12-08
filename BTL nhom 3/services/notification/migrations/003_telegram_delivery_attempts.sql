ALTER TABLE reminder_deliveries
    ADD COLUMN next_attempt_at timestamptz,
    DROP CONSTRAINT reminder_deliveries_status_check,
    ADD CONSTRAINT reminder_deliveries_status_check
        CHECK (status IN ('pending', 'sending', 'sent', 'skipped', 'cancelled', 'failed', 'unknown')),
    ADD CONSTRAINT reminder_deliveries_retry_status_check
        CHECK (status = 'pending' OR next_attempt_at IS NULL);

DROP INDEX reminder_deliveries_pending_time;

CREATE INDEX reminder_deliveries_dispatch_time
    ON reminder_deliveries (COALESCE(next_attempt_at, scheduled_at))
    WHERE status IN ('pending', 'sending');
