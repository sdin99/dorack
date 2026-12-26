-- What the gauges showed, kept for a year. Close together for a day, then
-- thinned out: `step` is how many minutes one row stands for.
CREATE TABLE monitoring.usage (
  step smallint NOT NULL,
  node_uid uuid NOT NULL REFERENCES inventory.nodes(uid) ON DELETE CASCADE,
  at timestamptz NOT NULL,
  -- 0 is the machine itself, 1 its first GPU.
  gpu smallint NOT NULL,
  -- Percent. The totals are in GiB.
  busy real,
  busy_max real,
  memory real,
  memory_max real,
  memory_total real,
  disk real,
  disk_total real,
  PRIMARY KEY (step, node_uid, at, gpu)
);
--> statement-breakpoint
-- What happened meanwhile. A run belongs to Dorack itself and has no node.
CREATE TABLE monitoring.marks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_uid uuid REFERENCES inventory.nodes(uid) ON DELETE CASCADE,
  kind text NOT NULL,
  started_at timestamptz NOT NULL,
  ended_at timestamptz
);
--> statement-breakpoint
CREATE INDEX marks_node_idx ON monitoring.marks (node_uid, started_at);
--> statement-breakpoint
CREATE UNIQUE INDEX marks_one_open ON monitoring.marks (node_uid, kind) WHERE ended_at IS NULL;
