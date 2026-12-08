ALTER TABLE analysis_runs ADD COLUMN request_id uuid NOT NULL DEFAULT gen_random_uuid();
