-- Disposable lab only. Deliberately outside the product migration folder.
CREATE SCHEMA enrollment;
ALTER TABLE auth.summary_control
  ADD COLUMN installation uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN registration_locked boolean NOT NULL DEFAULT true,
  ADD COLUMN registration_epoch integer NOT NULL DEFAULT 0;

CREATE FUNCTION enrollment.lock_registration() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.registration_locked := true;
  NEW.registration_epoch := OLD.registration_epoch + 1;
  RETURN NEW;
END $$;
CREATE TRIGGER lock_registration BEFORE UPDATE OF paused ON auth.summary_control
  FOR EACH ROW WHEN (NEW.paused) EXECUTE FUNCTION enrollment.lock_registration();

-- Include inserts by other writers, even when a preview saw no overlapping rows.
-- Keep a tombstone for archive/restore and deletion. Quota writes never touch it.
CREATE TABLE enrollment.targets (uid uuid PRIMARY KEY, version bigint NOT NULL DEFAULT 0);
CREATE FUNCTION enrollment.changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE affected uuid[];
BEGIN
  IF TG_TABLE_NAME = 'nodes' THEN
    IF TG_OP = 'INSERT' THEN affected := ARRAY[NEW.uid];
    ELSIF TG_OP = 'DELETE' THEN affected := ARRAY[OLD.uid];
    ELSE affected := ARRAY[OLD.uid, NEW.uid];
    END IF;
  ELSE
    IF TG_OP = 'INSERT' THEN affected := NEW.node_uids;
    ELSIF TG_OP = 'DELETE' THEN affected := OLD.node_uids;
    ELSE affected := OLD.node_uids || NEW.node_uids;
    END IF;
  END IF;
  INSERT INTO enrollment.targets(uid)
    SELECT DISTINCT u FROM unnest(affected) u ORDER BY u
    ON CONFLICT (uid) DO UPDATE SET version = enrollment.targets.version + 1;
  RETURN NULL;
END $$;
CREATE TRIGGER membership AFTER INSERT OR DELETE OR UPDATE OF uid, archived_at ON inventory.nodes
  FOR EACH ROW EXECUTE FUNCTION enrollment.changed();
CREATE TRIGGER grants AFTER INSERT OR DELETE OR UPDATE OF revoked_at, suspended_at, node_uids,
  expires_at ON auth.mcp_connections FOR EACH ROW EXECUTE FUNCTION enrollment.changed();
CREATE TRIGGER keys AFTER INSERT OR DELETE OR UPDATE OF issued_at, revoked_at, suspended_at,
  node_uids, expires_at ON auth.summary_keys FOR EACH ROW EXECUTE FUNCTION enrollment.changed();

CREATE TABLE enrollment.requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  installation uuid NOT NULL, peer text UNIQUE NOT NULL, code_hash text NOT NULL,
  generation integer NOT NULL, epoch integer NOT NULL,
  started timestamptz NOT NULL DEFAULT statement_timestamp(),
  deadline timestamptz NOT NULL DEFAULT statement_timestamp() + interval '10 minutes',
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  owner_id uuid, session_hash text, consumed timestamptz,
  CHECK (deadline <= started + interval '10 minutes'),
  CHECK ((owner_id IS NULL) = (session_hash IS NULL))
);
-- Separate tabs can obtain separate proofs. They compete for one request.
CREATE TABLE enrollment.reviews (
  proof text PRIMARY KEY, request_id uuid REFERENCES enrollment.requests(id),
  actor uuid NOT NULL, session_hash text NOT NULL,
  operation text NOT NULL CHECK (operation IN ('unlock','register')),
  binding text NOT NULL, node_uids uuid[], expires_ms bigint,
  deadline timestamptz NOT NULL, used timestamptz,
  CHECK ((operation = 'register') = (request_id IS NOT NULL))
);
CREATE TABLE enrollment.jobs (
  request_id uuid PRIMARY KEY REFERENCES enrollment.requests(id),
  proof text UNIQUE NOT NULL REFERENCES enrollment.reviews(proof),
  approved_scope text NOT NULL,
  leaf text UNIQUE, connection_id uuid UNIQUE REFERENCES auth.mcp_connections(id),
  CHECK (connection_id IS NULL OR leaf IS NOT NULL)
);
-- Simulates a separate issuer ledger using an independent transaction.
CREATE TABLE enrollment.issued (
  request_id uuid PRIMARY KEY, binding text NOT NULL, leaf text UNIQUE NOT NULL
);
CREATE TABLE enrollment.audit (
  event text NOT NULL CHECK (event IN ('approved','activated','unlocked')),
  subject uuid NOT NULL, actor uuid NOT NULL, occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (event, subject)
);
