CREATE TABLE reminder_outbox (
    event_id uuid PRIMARY KEY,
    reminder_id uuid NOT NULL REFERENCES reminders(id),
    version bigint NOT NULL,
    payload jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    published_at timestamptz,
    UNIQUE (reminder_id, version)
);
CREATE INDEX reminder_outbox_pending ON reminder_outbox(created_at, event_id)
    WHERE published_at IS NULL;

CREATE FUNCTION snapshot_reminder_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    event uuid := gen_random_uuid();
    kind text;
    recipients uuid[];
BEGIN
    IF TG_OP = 'UPDATE' AND NEW.version = OLD.version THEN
        RETURN NEW;
    END IF;
    kind := CASE WHEN NEW.status='cancelled' THEN 'reminder.cancelled'
                 WHEN TG_OP='INSERT' THEN 'reminder.created' ELSE 'reminder.updated' END;
    SELECT ARRAY(SELECT m.user_id FROM memberships m JOIN users u ON u.id=m.user_id
                 WHERE m.group_id=NEW.group_id AND u.status='active' AND u.deleted_at IS NULL
                 ORDER BY m.user_id) INTO recipients;
    INSERT INTO reminder_outbox(event_id, reminder_id, version, payload)
    VALUES (event, NEW.id, NEW.version, jsonb_build_object(
        'eventId', event, 'type', kind, 'reminderId', NEW.id, 'groupId', NEW.group_id,
        'version', NEW.version, 'recipientUserIds', recipients,
        'sendAt', CASE WHEN NEW.status <> 'cancelled'
                       THEN NEW.starts_at - NEW.lead_minutes * interval '1 minute' END
    ));
    RETURN NEW;
END;
$$;
CREATE TRIGGER reminder_change AFTER INSERT OR UPDATE OF version ON reminders
    FOR EACH ROW EXECUTE FUNCTION snapshot_reminder_change();
