-- Install one snapshot writer for live changes and for the upgrade from existing schedules.
LOCK TABLE reminders IN SHARE ROW EXCLUSIVE MODE;

CREATE FUNCTION enqueue_reminder_snapshot(snapshot reminders) RETURNS void
LANGUAGE sql AS $$
    WITH event AS (SELECT gen_random_uuid() AS id)
    INSERT INTO reminder_outbox(event_id, reminder_id, version, payload)
    SELECT event.id, (snapshot).id, (snapshot).version, jsonb_build_object(
        'eventId', event.id,
        'type', CASE WHEN (snapshot).status = 'cancelled' THEN 'reminder.cancelled'
                     WHEN (snapshot).version = 1 THEN 'reminder.created' ELSE 'reminder.updated' END,
        'reminderId', (snapshot).id,
        'groupId', (snapshot).group_id,
        'version', (snapshot).version,
        'recipientUserIds', ARRAY(
            SELECT m.user_id FROM memberships m JOIN users u ON u.id = m.user_id
            WHERE m.group_id = (snapshot).group_id AND u.status = 'active' AND u.deleted_at IS NULL
            ORDER BY m.user_id
        ),
        'sendAt', CASE WHEN (snapshot).status = 'active'
                       THEN (snapshot).starts_at - (snapshot).lead_minutes * interval '1 minute' END
    )
    FROM event
    ON CONFLICT (reminder_id, version) DO NOTHING;
$$;

CREATE OR REPLACE FUNCTION snapshot_reminder_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' OR NEW.version <> OLD.version THEN
        PERFORM enqueue_reminder_snapshot(NEW);
    END IF;
    RETURN NEW;
END;
$$;

-- Capture current membership for future reminders not already recorded by the outbox.
SELECT enqueue_reminder_snapshot(r)
FROM reminders r
WHERE r.status = 'active'
  AND r.starts_at - r.lead_minutes * interval '1 minute' > statement_timestamp()
  AND NOT EXISTS (
      SELECT 1 FROM reminder_outbox o WHERE o.reminder_id = r.id AND o.version = r.version
  );
