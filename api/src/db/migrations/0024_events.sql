-- One row for one thing that happened, whichever tables noticed it: a silence
-- in `marks`, a failure in `outages`, or both. The names and the values of that
-- time are copied, because nodes change and minutes are kept for a day only.
CREATE TABLE monitoring.events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_uid uuid NOT NULL REFERENCES inventory.nodes(uid) ON DELETE CASCADE,
  -- Null when it is about the server and not about one check.
  check_key text,
  kind text NOT NULL,
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  mark_id uuid UNIQUE REFERENCES monitoring.marks(id) ON DELETE SET NULL,
  outage_id uuid UNIQUE REFERENCES monitoring.outages(id) ON DELETE SET NULL,
  -- Nodes that failed along with it.
  also uuid[] NOT NULL DEFAULT '{}',
  facts jsonb NOT NULL,
  -- Readings around it, minute by minute, and until when they were copied.
  kept jsonb,
  kept_until timestamptz
);
--> statement-breakpoint
CREATE INDEX events_started_idx ON monitoring.events (started_at DESC);
--> statement-breakpoint
CREATE INDEX events_node_idx ON monitoring.events (node_uid, started_at DESC);
--> statement-breakpoint
-- One row. How many days the hourly values and the events stay; 0 is for good.
CREATE TABLE monitoring.settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  keep_days integer NOT NULL DEFAULT 365 CHECK (keep_days >= 0)
);
