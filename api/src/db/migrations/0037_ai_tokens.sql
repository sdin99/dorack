-- A connection by address and token is a connection like the others. Its link has a name
-- and the app that it is for, one access token until the connection is over, and
-- nothing to refresh.
ALTER TABLE auth.ai_links
  ADD COLUMN name text,
  ADD COLUMN app text,
  ADD COLUMN seen_at timestamptz,
  ADD COLUMN seen_from text,
  ADD CONSTRAINT ai_links_token CHECK ((name IS NULL) = (app IS NULL)
    AND (name IS NULL OR (code_hash IS NULL AND refresh_hash IS NULL)));
--> statement-breakpoint
-- As long as an API key. A sign-in still lasts 30 days at most (ai-connections.ts).
ALTER TABLE auth.mcp_connections DROP CONSTRAINT mcp_connections_check;
--> statement-breakpoint
ALTER TABLE auth.mcp_connections ADD CONSTRAINT mcp_connections_period
  CHECK (expires_at > issued_at AND expires_at <= issued_at + interval '2160 hours');
--> statement-breakpoint
-- A new token starts the time of its connection again. Nothing else may change it, and it
-- always takes a new revision, so the token before stops at once.
CREATE OR REPLACE FUNCTION auth.protect_mcp_connection() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  again boolean := (NEW.issued_at, NEW.expires_at) IS DISTINCT FROM (OLD.issued_at, OLD.expires_at);
BEGIN
  IF (NEW.id, NEW.issuer_id, NEW.peer_hash, NEW.scope, NEW.policy_version)
      IS DISTINCT FROM
     (OLD.id, OLD.issuer_id, OLD.peer_hash, OLD.scope, OLD.policy_version)
     OR (NEW.node_uids IS DISTINCT FROM OLD.node_uids
       AND current_setting('dorack.own_nodes_of', true) IS DISTINCT FROM OLD.id::text)
     OR (again AND (NEW.issued_at <= OLD.issued_at OR OLD.revoked_at IS NOT NULL OR OLD.suspended_at IS NOT NULL
       OR NOT EXISTS (SELECT 1 FROM auth.ai_links l WHERE l.connection_id = OLD.id AND l.name IS NOT NULL)))
     OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at)
     OR (OLD.suspended_at IS NOT NULL AND NEW.suspended_at IS DISTINCT FROM OLD.suspended_at) THEN
    RAISE EXCEPTION 'immutable MCP grant';
  END IF;
  -- An explicit repeat pause invalidates an outstanding review, too.
  IF again OR NEW.revision > OLD.revision OR
     (NEW.approved_generation, NEW.suspended_at, NEW.revoked_at)
      IS DISTINCT FROM (OLD.approved_generation, OLD.suspended_at, OLD.revoked_at) THEN
    NEW.revision := OLD.revision + 1;
  ELSE
    NEW.revision := OLD.revision;
  END IF;
  RETURN NEW;
END;
$$;
