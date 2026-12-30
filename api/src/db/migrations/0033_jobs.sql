-- A job that has to end by itself, such as a renewal or a dump. It tells Dorack
-- so by a request to an address of its own, of which only the hash is kept.
CREATE TABLE monitoring.jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_uid uuid NOT NULL REFERENCES inventory.nodes(uid) ON DELETE CASCADE,
  name text NOT NULL,
  schedule jsonb NOT NULL,
  -- The clock that the schedule goes by.
  zone text NOT NULL,
  -- Minutes from the time it is due until it has to be over.
  grace integer NOT NULL CHECK (grace BETWEEN 5 AND 10080),
  key_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Since when the schedule is the one above.
  set_at timestamptz NOT NULL DEFAULT now(),
  paused_at timestamptz,
  -- Nothing is expected before the first signal.
  first_at timestamptz,
  -- The next time that no run belongs to yet.
  next_at timestamptz
);
--> statement-breakpoint
CREATE INDEX jobs_node_idx ON monitoring.jobs (node_uid);
--> statement-breakpoint
-- The last runs. A run that failed or never ended carries what people were told
-- of it, until one is completed.
CREATE TABLE monitoring.job_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  position bigint GENERATED ALWAYS AS IDENTITY,
  job_id uuid NOT NULL REFERENCES monitoring.jobs(id) ON DELETE CASCADE,
  -- Null for a run that nobody expected at that time.
  due_at timestamptz,
  -- Only while it is running.
  deadline_at timestamptz,
  started_at timestamptz,
  ended_at timestamptz,
  state text NOT NULL CHECK (state IN ('running', 'ok', 'failed', 'missed', 'unknown', 'skipped')),
  code bigint,
  -- 'held' while the server itself may be the reason. Then nobody is told yet.
  trouble text CHECK (trouble IN ('held', 'open', 'closed')),
  since timestamptz,
  opened_at timestamptz,
  closed_at timestamptz,
  event_id uuid REFERENCES monitoring.events(id) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE INDEX job_runs_job_idx ON monitoring.job_runs (job_id, position DESC);
--> statement-breakpoint
CREATE UNIQUE INDEX job_runs_one_trouble ON monitoring.job_runs (job_id) WHERE trouble IN ('held', 'open');
--> statement-breakpoint
CREATE TABLE monitoring.job_deliveries (
  run_id uuid NOT NULL REFERENCES monitoring.job_runs(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES monitoring.channels(id) ON DELETE CASCADE,
  opened_sent_at timestamptz,
  closed_sent_at timestamptz,
  PRIMARY KEY (run_id, channel_id)
);
--> statement-breakpoint
-- Since when Dorack has been there to hear a signal, and when it last was.
ALTER TABLE monitoring.settings
  ADD COLUMN listening_since timestamptz,
  ADD COLUMN listening_seen timestamptz;
--> statement-breakpoint
-- Whoever hears of outages hears of jobs too. There are none until somebody adds one.
UPDATE monitoring.channels SET gets = coalesce(gets, '["alerts"]'::jsonb) || '["jobs"]'::jsonb
  WHERE gets IS NULL OR gets ? 'alerts';
