-- A single durable stop across all processes. Store the last stop and
-- restart with the state itself, independent of the per-read audit sink.
CREATE TABLE auth.summary_control (
  id integer PRIMARY KEY CHECK (id = 1),
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  paused boolean NOT NULL DEFAULT false,
  stopped_at timestamptz,
  stopped_by uuid,
  resumed_at timestamptz,
  resumed_by uuid,
  CHECK (NOT paused OR (stopped_at IS NOT NULL AND stopped_by IS NOT NULL))
);
--> statement-breakpoint
INSERT INTO auth.summary_control (id) VALUES (1);
