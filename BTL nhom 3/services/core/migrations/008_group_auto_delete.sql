-- Additive upgrade for room member removal, ownership transfer, and auto-deleting 1-member rooms.
-- Keep unpublished reminder.cancelled outbox snapshots when a room and its reminders are deleted.
ALTER TABLE reminder_outbox
    DROP CONSTRAINT IF EXISTS reminder_outbox_reminder_id_fkey;

-- Preserve users' personal calendar events when a linked group is deleted by clearing group_id.
ALTER TABLE user_calendar_events
    DROP CONSTRAINT IF EXISTS user_calendar_events_group_id_fkey,
    ADD CONSTRAINT user_calendar_events_group_id_fkey
        FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE SET NULL;
