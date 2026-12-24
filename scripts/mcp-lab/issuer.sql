-- Disposable issuer project only. The bootstrap role owns schema and fixtures.
BEGIN;
CREATE ROLE mcp_signer LOGIN NOINHERIT;
CREATE ROLE registration_app LOGIN NOINHERIT;
CREATE ROLE issue_owner NOLOGIN;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE TEMPORARY ON DATABASE summary_c1_test FROM PUBLIC;
CREATE SCHEMA signing;
REVOKE ALL ON SCHEMA signing FROM PUBLIC;
GRANT USAGE ON SCHEMA signing TO mcp_signer, registration_app, issue_owner;
GRANT USAGE ON SCHEMA auth,enrollment TO issue_owner, registration_app;
GRANT USAGE ON SCHEMA inventory TO registration_app;

CREATE TABLE signing.root (
  id integer PRIMARY KEY CHECK (id = 1),
  der bytea NOT NULL CHECK (octet_length(der) BETWEEN 128 AND 2048),
  fingerprint text GENERATED ALWAYS AS (encode(sha256(der),'hex')) STORED
);
ALTER TABLE enrollment.proof_policy ADD COLUMN expires_sec bigint NOT NULL;
ALTER TABLE enrollment.audit DROP CONSTRAINT audit_event_check;
ALTER TABLE enrollment.audit ADD CHECK (event IN ('approved','activated','unlocked','issued','abandoned'));

-- Only the registration server can stage an already approved job.
CREATE TABLE signing.queue (
  request_id uuid PRIMARY KEY REFERENCES enrollment.jobs(request_id),
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  versions text NOT NULL,
  until_at timestamptz NOT NULL DEFAULT statement_timestamp() + interval '5 seconds'
);
CREATE TABLE signing.reservations (
  request_id uuid PRIMARY KEY REFERENCES signing.queue(request_id),
  worker_pid integer NOT NULL DEFAULT pg_backend_pid(),
  issuer text NOT NULL,
  serial text NOT NULL DEFAULT '01' || replace(gen_random_uuid()::text,'-',''),
  start_sec bigint NOT NULL DEFAULT floor(extract(epoch FROM clock_timestamp())),
  UNIQUE (issuer,serial)
);
CREATE TABLE signing.results (
  request_id uuid PRIMARY KEY REFERENCES signing.reservations(request_id),
  der bytea NOT NULL CHECK (octet_length(der) BETWEEN 128 AND 2048),
  leaf text GENERATED ALWAYS AS (encode(sha256(der),'hex')) STORED UNIQUE
);

-- A lost worker's reservation stays consumed even if it never signed.
CREATE TABLE signing.abandoned (
  request_id uuid PRIMARY KEY REFERENCES signing.reservations(request_id)
);

-- Fixture coordinator only. The harness must first establish worker exit.
-- A live (or reused) backend PID conservatively blocks abandonment.
CREATE FUNCTION signing.abandon(job uuid) RETURNS text
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE worker integer;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'fresh snapshot required';
  END IF;
  PERFORM 1 FROM enrollment.jobs WHERE request_id = job FOR UPDATE;
  SELECT worker_pid INTO STRICT worker FROM signing.reservations WHERE request_id = job FOR UPDATE;
  IF EXISTS (SELECT FROM signing.results WHERE request_id = job) THEN RETURN 'stored'; END IF;
  IF EXISTS (SELECT FROM signing.abandoned WHERE request_id = job) THEN RETURN 'abandoned'; END IF;
  IF EXISTS (SELECT FROM pg_stat_activity WHERE pid = worker) THEN RETURN 'waiting'; END IF;
  INSERT INTO signing.abandoned VALUES (job);
  INSERT INTO enrollment.audit(event,subject,actor)
    SELECT 'abandoned',id,owner_id FROM enrollment.requests WHERE id = job;
  RETURN 'abandoned';
END $$;

GRANT SELECT ON ALL TABLES IN SCHEMA enrollment,signing TO registration_app;
GRANT SELECT ON inventory.nodes, auth.sessions, auth.summary_control, auth.mcp_sessions,
  auth.mcp_connections, auth.mcp_reads, auth.summary_keys TO registration_app;
GRANT SELECT(id) ON auth.users TO registration_app;
GRANT INSERT, UPDATE ON enrollment.challenges,enrollment.requests,enrollment.reviews TO registration_app;
GRANT INSERT(request_id,proof,approved_scope), UPDATE(leaf) ON enrollment.jobs TO registration_app;
GRANT INSERT ON enrollment.audit TO registration_app;
GRANT INSERT(request_id,digest,versions) ON signing.queue TO registration_app;
GRANT UPDATE(registration_locked,registration_epoch) ON auth.summary_control TO registration_app;
-- PostgreSQL row locks need UPDATE on at least one column. Block direct changes.
CREATE FUNCTION signing.lock_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = 'registration_app' THEN RAISE EXCEPTION 'lock only'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER coordinator_audit BEFORE INSERT ON enrollment.audit
  FOR EACH ROW WHEN (NEW.event = 'abandoned')
  EXECUTE FUNCTION signing.lock_only();
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['auth.users','auth.sessions','inventory.nodes','enrollment.targets','enrollment.proof_policy',
    'auth.mcp_connections','auth.mcp_sessions']
  LOOP
    EXECUTE format('GRANT UPDATE ON %s TO registration_app', t);
    EXECUTE format('CREATE TRIGGER lab_lock_only BEFORE UPDATE ON %s FOR EACH ROW EXECUTE FUNCTION signing.lock_only()', t);
  END LOOP;
END $$;
GRANT INSERT ON auth.mcp_reads TO registration_app;
GRANT UPDATE ON auth.mcp_reads TO registration_app;
GRANT SELECT ON enrollment.jobs,enrollment.requests,enrollment.reviews,enrollment.proof_policy,
  enrollment.targets,auth.sessions,auth.summary_control,signing.root,signing.queue,signing.reservations TO issue_owner;
GRANT INSERT ON signing.root,signing.reservations,signing.results TO issue_owner;
GRANT SELECT ON signing.abandoned TO issue_owner;
-- Only the non-login function owner needs a column privilege for row locking.
GRANT UPDATE(worker_pid) ON signing.reservations TO issue_owner;
GRANT CREATE ON SCHEMA signing TO issue_owner;
SET LOCAL ROLE issue_owner;

CREATE FUNCTION signing.publish(ca bytea) RETURNS void LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
  INSERT INTO signing.root VALUES (1,ca)
$$;

-- A claim commits before the process signs anything. No retry can acquire
-- a second reservation. The caller cannot choose or supply the payload.
CREATE FUNCTION signing.take() RETURNS TABLE (
  payload text, csr bytea, digest text, serial text, start_sec bigint, end_sec bigint, cutoff_ms bigint
) LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH candidate AS MATERIALIZED (
    SELECT r.id, r.csr_der, q.digest, r.issuer_hash, v.expires_ms / 1000 AS end_sec,
      floor(extract(epoch FROM least(q.until_at, r.deadline, s.expires_at)) * 1000)::bigint AS cutoff_ms,
      concat_ws('|','dorack/issue/v1', r.installation, r.id, j.approved_scope, r.csr_hash,
        r.peer, r.proof_version, r.issuance_version, r.issuer_hash, r.generation, r.epoch,
        floor(extract(epoch FROM r.deadline)*1000)::bigint, v.expires_ms) AS payload
    FROM signing.queue q
    JOIN enrollment.requests r ON r.id = q.request_id
    JOIN enrollment.jobs j ON j.request_id = r.id
    JOIN enrollment.reviews v ON v.proof = j.proof AND v.request_id = r.id
    JOIN auth.sessions s ON s.token_hash = r.session_hash AND s.user_id = r.owner_id
    JOIN auth.summary_control g ON g.id = 1 AND g.installation = r.installation
    JOIN enrollment.proof_policy p ON p.id = 1 AND p.issuer_hash = r.issuer_hash
    JOIN signing.root ca ON ca.id = 1 AND ca.fingerprint = p.issuer_hash
    WHERE r.consumed IS NOT NULL AND v.used IS NOT NULL AND v.operation = 'register'
      AND v.actor = r.owner_id AND v.session_hash = r.session_hash
      AND j.leaf IS NULL AND j.connection_id IS NULL
      AND NOT g.registration_locked AND r.generation = g.stop_generation AND r.epoch = g.registration_epoch
      AND p.issuance_version = r.issuance_version AND v.expires_ms <= p.expires_sec * 1000
      AND least(q.until_at,r.deadline,s.expires_at,to_timestamp(v.expires_ms / 1000.0)) > clock_timestamp()
      AND q.versions = (SELECT string_agg(t.version::text,',' ORDER BY t.uid)
          FROM enrollment.targets t WHERE t.uid = ANY(v.node_uids))
      AND NOT EXISTS (SELECT FROM signing.reservations a WHERE a.request_id = r.id)
    ORDER BY q.until_at
  ), won AS (
    INSERT INTO signing.reservations(request_id,issuer)
    SELECT c.id, c.issuer_hash FROM candidate c
      WHERE encode(sha256(convert_to(c.payload,'UTF8')),'hex') = c.digest
      ORDER BY c.cutoff_ms LIMIT 1
    ON CONFLICT DO NOTHING RETURNING *
  )
  SELECT c.payload,c.csr_der,c.digest,w.serial,w.start_sec,c.end_sec,c.cutoff_ms
  FROM candidate c JOIN won w ON c.id = w.request_id
$$;

CREATE FUNCTION signing.record(job uuid, fingerprint text, certificate bytea) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'fresh snapshot required';
  END IF;
  -- Take the same lock as abandon, then read its decision in a new statement.
  PERFORM 1 FROM signing.reservations WHERE request_id = job FOR UPDATE;
  IF NOT FOUND OR EXISTS (SELECT FROM signing.abandoned WHERE request_id = job) THEN
    RAISE EXCEPTION 'unavailable reservation';
  END IF;
  INSERT INTO signing.results(request_id,der)
    SELECT q.request_id,certificate FROM signing.queue q
    JOIN signing.reservations a USING (request_id)
    WHERE q.request_id = job AND q.digest = fingerprint;
  IF NOT FOUND THEN RAISE EXCEPTION 'unreserved result'; END IF;
END $$;
RESET ROLE;
REVOKE CREATE ON SCHEMA signing FROM issue_owner;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA signing FROM PUBLIC;
GRANT EXECUTE ON FUNCTION signing.publish(bytea),signing.take(),signing.record(uuid,text,bytea) TO mcp_signer;
COMMIT;
