-- Bytes per second, and how many programs Linux ended for want of memory.
ALTER TABLE monitoring.usage
  ADD COLUMN net_in real, ADD COLUMN net_in_max real, ADD COLUMN net_out real, ADD COLUMN net_out_max real,
  ADD COLUMN disk_read real, ADD COLUMN disk_read_max real, ADD COLUMN disk_write real, ADD COLUMN disk_write_max real,
  ADD COLUMN oom integer;
--> statement-breakpoint
-- What used a machine the most, once a minute, for a week.
CREATE TABLE monitoring.processes (
  node_uid uuid NOT NULL REFERENCES inventory.nodes(uid) ON DELETE CASCADE,
  at timestamptz NOT NULL,
  list jsonb NOT NULL,
  PRIMARY KEY (node_uid, at)
);
--> statement-breakpoint
CREATE INDEX processes_at_idx ON monitoring.processes (at);
--> statement-breakpoint
-- 'host' or 'agent', if one of them said that it was being stopped.
ALTER TABLE monitoring.marks ADD COLUMN cause text;
--> statement-breakpoint
-- Who had which agent updated, and what came of it.
CREATE TABLE monitoring.agent_updates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Hosts that were chosen together, one after the other in this order.
  batch uuid NOT NULL,
  place smallint NOT NULL,
  agent_id uuid NOT NULL REFERENCES monitoring.agents(id) ON DELETE CASCADE,
  node_uid uuid NOT NULL REFERENCES inventory.nodes(uid) ON DELETE CASCADE,
  from_version text NOT NULL,
  version text NOT NULL,
  state text NOT NULL DEFAULT 'queued',
  reason text,
  asked_by text NOT NULL,
  asked_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  tried_at timestamptz,
  ended_at timestamptz
);
--> statement-breakpoint
CREATE INDEX agent_updates_batch_idx ON monitoring.agent_updates (asked_at, batch);
--> statement-breakpoint
CREATE INDEX agent_updates_agent_idx ON monitoring.agent_updates (agent_id, ended_at);
--> statement-breakpoint
-- One at a time, whatever happens.
CREATE UNIQUE INDEX agent_updates_one_sent ON monitoring.agent_updates (state) WHERE state = 'sent';
