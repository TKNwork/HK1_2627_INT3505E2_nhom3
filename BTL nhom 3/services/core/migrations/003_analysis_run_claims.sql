-- Issue #47 (T14-C02): durable claim/lease columns for the analysis-run work queue.
-- Additive only: 002_analysis_reminders.sql stays unchanged.
ALTER TABLE analysis_runs
    ADD COLUMN attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    ADD COLUMN claim_token uuid,
    ADD COLUMN claim_expires_at timestamptz;

-- Rows left in 'processing' before claims existed get an already-expired lease,
-- so the recovery path can reclaim them instead of leaving them stuck.
UPDATE analysis_runs
SET claim_token = gen_random_uuid(), claim_expires_at = now(), attempt_count = 1
WHERE status = 'processing';

ALTER TABLE analysis_runs ADD CONSTRAINT analysis_run_claim CHECK (
    status <> 'processing' OR (claim_token IS NOT NULL AND claim_expires_at IS NOT NULL)
);
