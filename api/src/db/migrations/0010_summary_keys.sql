CREATE TABLE auth.summary_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issuer_id uuid NOT NULL,
  name varchar(128) NOT NULL,
  scope text NOT NULL CHECK (scope = 'status.summary.read'),
  policy_version integer NOT NULL,
  node_uids uuid[] NOT NULL CHECK (cardinality(node_uids) > 0),
  preview_hash text,
  preview_until timestamptz NOT NULL,
  key_hash text UNIQUE,
  issued_at timestamptz,
  expires_at timestamptz NOT NULL,
  suspended_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz,
  CHECK ((issued_at IS NULL AND preview_hash IS NOT NULL AND key_hash IS NULL)
      OR (issued_at IS NOT NULL AND preview_hash IS NULL AND key_hash IS NOT NULL AND expires_at > issued_at))
);
--> statement-breakpoint
CREATE INDEX summary_keys_targets ON auth.summary_keys USING gin (node_uids);
--> statement-breakpoint
-- All archive paths, including older writers, invalidate pending confirmations
-- and issued keys atomically. Restore never clears this timestamp.
CREATE FUNCTION auth.suspend_node_keys() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.archived_at IS NULL AND NEW.uid = OLD.uid THEN
    RETURN NULL;
  END IF;
  UPDATE auth.summary_keys SET suspended_at = clock_timestamp()
    WHERE node_uids @> ARRAY[OLD.uid] AND suspended_at IS NULL
      AND revoked_at IS NULL AND expires_at > clock_timestamp();
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER suspend_node_keys AFTER UPDATE OF archived_at, uid OR DELETE
  ON inventory.nodes FOR EACH ROW EXECUTE FUNCTION auth.suspend_node_keys();
