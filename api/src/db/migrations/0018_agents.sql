-- An agent proves itself with a key made on its own host. Only the public half
-- is kept here, so a leaked database cannot report as anyone.
CREATE TABLE monitoring.agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_uid uuid NOT NULL REFERENCES inventory.nodes(uid) ON DELETE CASCADE,
  public_key text NOT NULL UNIQUE,
  report jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz,
  revoked_at timestamptz
);
--> statement-breakpoint
CREATE UNIQUE INDEX agents_one_per_node ON monitoring.agents(node_uid) WHERE revoked_at IS NULL;
--> statement-breakpoint
-- One waiting code per node. The code itself is shown once and never stored.
CREATE TABLE monitoring.agent_enrollments (
  node_uid uuid PRIMARY KEY REFERENCES inventory.nodes(uid) ON DELETE CASCADE,
  code_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  agent_id uuid REFERENCES monitoring.agents(id) ON DELETE SET NULL,
  used_at timestamptz
);
