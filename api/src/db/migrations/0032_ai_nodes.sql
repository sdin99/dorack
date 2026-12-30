-- What an AI connection may change of the nodes. NULL is nothing, which is
-- what every connection starts with, those from before as well.
ALTER TABLE auth.ai_links
  ADD COLUMN node_policy jsonb,
  ADD COLUMN node_revision uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN node_times bigint[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT scoped_nodes CHECK (books OR node_policy IS NULL);
--> statement-breakpoint
-- One row for each node that somebody asked an AI for. `change` is what was
-- asked, `before` what it takes to undo it.
CREATE TABLE inventory.ai_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES auth.ai_links(connection_id),
  request_hash text NOT NULL,
  payload_hash text NOT NULL,
  position smallint NOT NULL,
  kind text NOT NULL CHECK (kind IN ('create','edit','delete','install')),
  state text NOT NULL CHECK (state IN ('pending','waiting','applied','rejected','reverted','expired')),
  -- A person asked for the agent of a node that the AI proposed.
  by_person boolean NOT NULL DEFAULT false,
  -- Nobody had to approve it.
  direct boolean NOT NULL DEFAULT false,
  node_uid uuid REFERENCES inventory.nodes(uid) ON DELETE SET NULL,
  name text NOT NULL,
  change jsonb NOT NULL DEFAULT '{}',
  before jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  decided_at timestamptz,
  UNIQUE (connection_id, request_hash, position)
);
--> statement-breakpoint
CREATE INDEX ai_node_changes_history ON inventory.ai_changes(connection_id, created_at DESC);
--> statement-breakpoint
CREATE INDEX ai_node_changes_node ON inventory.ai_changes(node_uid);
--> statement-breakpoint
CREATE UNIQUE INDEX ai_node_changes_install ON inventory.ai_changes(node_uid) WHERE kind = 'install' AND state IN ('pending','waiting');
--> statement-breakpoint
-- The code that an AI got for this. A code that a person made has none.
ALTER TABLE monitoring.agent_enrollments
  ADD COLUMN change_id uuid REFERENCES inventory.ai_changes(id) ON DELETE CASCADE;
--> statement-breakpoint
-- As in 0014, but a connection that deletes one of its nodes gives it up
-- instead of being suspended for it, and gets it back when that is undone.
-- Everybody else who shares that node is suspended as before.
CREATE OR REPLACE FUNCTION auth.protect_mcp_connection() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.issuer_id, NEW.peer_hash, NEW.scope, NEW.policy_version, NEW.issued_at, NEW.expires_at)
      IS DISTINCT FROM
     (OLD.id, OLD.issuer_id, OLD.peer_hash, OLD.scope, OLD.policy_version, OLD.issued_at, OLD.expires_at)
     OR (NEW.node_uids IS DISTINCT FROM OLD.node_uids
       AND current_setting('dorack.own_nodes_of', true) IS DISTINCT FROM OLD.id::text)
     OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at)
     OR (OLD.suspended_at IS NOT NULL AND NEW.suspended_at IS DISTINCT FROM OLD.suspended_at) THEN
    RAISE EXCEPTION 'immutable MCP grant';
  END IF;
  -- An explicit repeat pause invalidates an outstanding review, too.
  IF NEW.revision > OLD.revision OR
     (NEW.approved_generation, NEW.suspended_at, NEW.revoked_at)
      IS DISTINCT FROM (OLD.approved_generation, OLD.suspended_at, OLD.revoked_at) THEN
    NEW.revision := OLD.revision + 1;
  ELSE
    NEW.revision := OLD.revision;
  END IF;
  RETURN NEW;
END;
$$;
