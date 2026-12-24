-- Neither existing credentials nor newly issued ones opt in implicitly.
ALTER TABLE auth.summary_keys
  ADD COLUMN external_allowed_at timestamptz,
  ADD COLUMN attempt_times bigint[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT summary_key_issued_before_access
    CHECK (external_allowed_at IS NULL OR issued_at IS NOT NULL),
  ADD CONSTRAINT summary_key_window CHECK (cardinality(attempt_times) <= 6);
--> statement-breakpoint
CREATE TABLE auth.summary_reads (
  request_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key_id uuid,
  policy_version integer,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  reason text NOT NULL CHECK (reason IN
    ('ok','invalid','unauthorized','inactive','not_enabled','forbidden','rate_limited','unavailable')),
  minute timestamptz,
  attempts integer NOT NULL DEFAULT 1 CHECK (attempts > 0),
  CHECK ((reason = 'ok') = (minute IS NULL)),
  CHECK (reason <> 'ok' OR (key_id IS NOT NULL AND policy_version IS NOT NULL AND attempts = 1))
);
--> statement-breakpoint
CREATE INDEX summary_reads_by_key ON auth.summary_reads (key_id, occurred_at DESC);
--> statement-breakpoint
CREATE INDEX summary_reads_expiry ON auth.summary_reads (occurred_at);
--> statement-breakpoint
-- One anonymous bucket per reason, without storing caller IPs or credentials.
CREATE UNIQUE INDEX summary_reads_denied ON auth.summary_reads (key_id, reason, minute)
  NULLS NOT DISTINCT WHERE minute IS NOT NULL;
