-- The 04 pause bit only controls 04 recovery. Every stop, even a repeat
-- stop by a previous server version, also invalidates all MCP approvals.
ALTER TABLE auth.summary_control ADD COLUMN stop_generation integer NOT NULL DEFAULT 0
  CHECK (stop_generation >= 0);
--> statement-breakpoint
CREATE FUNCTION auth.advance_summary_stop() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.stop_generation := OLD.stop_generation + 1;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER advance_summary_stop BEFORE UPDATE OF paused ON auth.summary_control
  FOR EACH ROW WHEN (NEW.paused) EXECUTE FUNCTION auth.advance_summary_stop();
--> statement-breakpoint
-- No grants are inferred from 04 keys. A different principal, peer, policy,
-- expiry or target set requires a new registration.
CREATE TABLE auth.mcp_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issuer_id uuid NOT NULL,
  peer_hash text NOT NULL UNIQUE CHECK (peer_hash ~ '^[0-9a-f]{64}$'),
  scope text NOT NULL CHECK (scope = 'status.summary.read'),
  policy_version integer NOT NULL CHECK (policy_version > 0),
  node_uids uuid[] NOT NULL CHECK (cardinality(node_uids) BETWEEN 1 AND 10000
    AND array_ndims(node_uids) = 1 AND array_position(node_uids, NULL) IS NULL),
  issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL CHECK (expires_at > issued_at AND expires_at <= issued_at + interval '720 hours'),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  approved_generation integer CHECK (approved_generation >= 0),
  suspended_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz,
  attempt_times bigint[] NOT NULL DEFAULT '{}' CHECK (cardinality(attempt_times) <= 6)
);
--> statement-breakpoint
CREATE INDEX mcp_connections_targets ON auth.mcp_connections USING gin(node_uids);
--> statement-breakpoint
CREATE FUNCTION auth.protect_mcp_connection() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.issuer_id, NEW.peer_hash, NEW.scope, NEW.policy_version, NEW.node_uids, NEW.issued_at, NEW.expires_at)
      IS DISTINCT FROM
     (OLD.id, OLD.issuer_id, OLD.peer_hash, OLD.scope, OLD.policy_version, OLD.node_uids, OLD.issued_at, OLD.expires_at)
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
--> statement-breakpoint
CREATE TRIGGER protect_mcp_connection BEFORE UPDATE ON auth.mcp_connections
  FOR EACH ROW EXECUTE FUNCTION auth.protect_mcp_connection();
--> statement-breakpoint
CREATE FUNCTION auth.suspend_mcp_targets() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.archived_at IS NULL AND NEW.uid = OLD.uid THEN
    RETURN NULL;
  END IF;
  UPDATE auth.mcp_connections SET suspended_at = clock_timestamp()
    WHERE node_uids @> ARRAY[OLD.uid] AND suspended_at IS NULL AND revoked_at IS NULL;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER suspend_mcp_targets AFTER UPDATE OF archived_at, uid OR DELETE ON inventory.nodes
  FOR EACH ROW WHEN (OLD.archived_at IS NULL) EXECUTE FUNCTION auth.suspend_mcp_targets();
--> statement-breakpoint
CREATE FUNCTION auth.suspend_mcp_issuer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.id = OLD.id THEN
    RETURN NULL;
  END IF;
  UPDATE auth.mcp_connections SET suspended_at = clock_timestamp()
    WHERE issuer_id = OLD.id AND suspended_at IS NULL AND revoked_at IS NULL;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER suspend_mcp_issuer AFTER UPDATE OF id OR DELETE ON auth.users
  FOR EACH ROW EXECUTE FUNCTION auth.suspend_mcp_issuer();
--> statement-breakpoint
CREATE TABLE auth.mcp_sessions (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  connection_id uuid NOT NULL REFERENCES auth.mcp_connections(id),
  revision integer NOT NULL CHECK (revision > 0),
  generation integer NOT NULL CHECK (generation >= 0),
  issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL CHECK (expires_at > issued_at AND expires_at <= issued_at + interval '5 minutes')
);
--> statement-breakpoint
CREATE INDEX mcp_sessions_expiry ON auth.mcp_sessions(expires_at);
--> statement-breakpoint
CREATE TABLE auth.mcp_reads (
  request_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid,
  revision integer,
  policy_version integer,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  reason text NOT NULL CHECK (reason IN ('ok','denied','rate_limited','unavailable')),
  minute timestamptz,
  attempts integer NOT NULL DEFAULT 1 CHECK (attempts > 0),
  CHECK ((reason = 'ok') = (minute IS NULL)),
  CHECK (reason <> 'ok' OR (connection_id IS NOT NULL AND revision IS NOT NULL
    AND policy_version IS NOT NULL AND attempts = 1))
);
--> statement-breakpoint
CREATE UNIQUE INDEX mcp_reads_denied ON auth.mcp_reads(connection_id, revision, reason, minute)
  NULLS NOT DISTINCT WHERE minute IS NOT NULL;
--> statement-breakpoint
CREATE INDEX mcp_reads_expiry ON auth.mcp_reads(occurred_at);
--> statement-breakpoint
CREATE TABLE auth.mcp_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  revision integer NOT NULL,
  action text NOT NULL CHECK (action IN ('pause','resume','revoke')),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
