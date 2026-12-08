-- Additive upgrade from week 13: never rewrite existing account/chat rows.
CREATE TABLE analysis_runs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    requested_by uuid NOT NULL REFERENCES users(id),
    group_id uuid NOT NULL REFERENCES groups(id),
    trigger_message_id uuid NOT NULL,
    focus_message_id uuid,
    idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 128),
    request_payload jsonb NOT NULL CHECK (jsonb_typeof(request_payload) = 'object'),
    status text NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'processing', 'completed', 'failed')),
    outcome text CHECK (outcome IN ('scheduled', 'needs_clarification', 'no_action')),
    evidence_message_ids uuid[] NOT NULL DEFAULT '{}',
    question text,
    error_code text CHECK (length(error_code) > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (requested_by, group_id, idempotency_key),
    UNIQUE (group_id, id),
    FOREIGN KEY (group_id, trigger_message_id) REFERENCES messages(group_id, id),
    FOREIGN KEY (group_id, focus_message_id) REFERENCES messages(group_id, id),
    CONSTRAINT analysis_run_result CHECK (
        (status IN ('queued', 'processing') AND outcome IS NULL AND question IS NULL
            AND error_code IS NULL AND cardinality(evidence_message_ids) = 0)
        OR (status = 'failed' AND error_code IS NOT NULL AND outcome IS NULL
            AND question IS NULL AND cardinality(evidence_message_ids) = 0)
        OR (status = 'completed' AND outcome IS NOT NULL AND error_code IS NULL AND (
            (outcome = 'scheduled' AND question IS NULL AND cardinality(evidence_message_ids) > 0)
            OR (outcome = 'needs_clarification' AND question IS NOT NULL
                AND length(btrim(question)) > 0 AND cardinality(evidence_message_ids) > 0)
            OR (outcome = 'no_action' AND question IS NULL AND cardinality(evidence_message_ids) = 0)
        ))
    )
);
CREATE INDEX analysis_runs_group_created ON analysis_runs(group_id, created_at, id);
CREATE INDEX analysis_runs_pending ON analysis_runs(status, created_at)
    WHERE status IN ('queued', 'processing');

CREATE TABLE reminders (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    group_id uuid NOT NULL REFERENCES groups(id),
    analysis_run_id uuid NOT NULL UNIQUE,
    title text NOT NULL CHECK (length(btrim(title)) > 0),
    starts_at timestamptz NOT NULL,
    timezone text NOT NULL CHECK (length(btrim(timezone)) > 0),
    location text,
    lead_minutes integer NOT NULL CHECK (lead_minutes >= 0),
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
    version bigint NOT NULL DEFAULT 1 CHECK (version >= 1),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (group_id, analysis_run_id) REFERENCES analysis_runs(group_id, id)
);
CREATE INDEX reminders_group_starts ON reminders(group_id, starts_at, id);
