-- Disposable completion overlay. The listener is trusted to attest the
-- authenticated socket only. No client-chosen grant fields enter its API.
BEGIN;
CREATE ROLE completion_app LOGIN NOINHERIT;
CREATE ROLE completion_owner NOLOGIN;
CREATE SCHEMA completion AUTHORIZATION completion_owner;
REVOKE ALL ON SCHEMA completion FROM PUBLIC;
GRANT USAGE ON SCHEMA completion TO completion_app,registration_app;
GRANT USAGE ON SCHEMA enrollment,signing,pickup,auth,inventory TO completion_owner;
GRANT SELECT ON enrollment.jobs,enrollment.reviews,enrollment.requests,enrollment.audit,
    enrollment.targets,enrollment.proof_policy,signing.root,signing.queue,signing.reservations,
    signing.results,signing.abandoned,pickup.releases,pickup.challenges,
    auth.summary_control,auth.mcp_connections,auth.summary_keys TO completion_owner;
GRANT SELECT(id),UPDATE(id) ON auth.users TO completion_owner;
GRANT SELECT(user_id,token_hash,expires_at),UPDATE(expires_at) ON auth.sessions TO completion_owner;
GRANT SELECT(uid,archived_at),UPDATE(uid) ON inventory.nodes TO completion_owner;
GRANT UPDATE(connection_id) ON enrollment.jobs TO completion_owner;
GRANT UPDATE(installation) ON auth.summary_control TO completion_owner;
GRANT UPDATE(issuer_hash) ON enrollment.proof_policy TO completion_owner;
GRANT INSERT(uid),UPDATE(version) ON enrollment.targets TO completion_owner;
GRANT INSERT(event,subject,actor) ON enrollment.audit TO completion_owner;
GRANT UPDATE(revision), INSERT(issuer_id,peer_hash,leaf_hash,scope,policy_version,node_uids,
    expires_at,approved_generation) ON auth.mcp_connections TO completion_owner;

-- registration_app may record approval and issuance but cannot claim completion.
CREATE TRIGGER completion_audit BEFORE INSERT ON enrollment.audit
  FOR EACH ROW WHEN (NEW.event='activated') EXECUTE FUNCTION signing.lock_only();
CREATE TRIGGER keep_accepted_leaf BEFORE UPDATE OF leaf ON enrollment.jobs
  FOR EACH ROW WHEN (OLD.leaf IS NOT NULL) EXECUTE FUNCTION enrollment.keep_evidence();

SET ROLE completion_owner;
CREATE TABLE completion.approved (
  request_id uuid PRIMARY KEY, owner_id uuid NOT NULL, session_hash text NOT NULL,
  deadline timestamptz NOT NULL, proof text NOT NULL, scope_hash text NOT NULL,
  nodes uuid[] NOT NULL, expires_ms bigint NOT NULL, versions text NOT NULL,
  overlap_set jsonb NOT NULL, policy integer NOT NULL, scope text NOT NULL
);

-- Match registration.mjs scope() including time-only expiry of other grants.
CREATE FUNCTION completion.overlaps_for(ids uuid[], own_link uuid DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_array(kind,id,uid) ORDER BY kind,id,uid),'[]')
    FROM (
      SELECT 'mcp' AS kind,id,unnest(node_uids) AS uid FROM auth.mcp_connections
        WHERE revoked_at IS NULL AND suspended_at IS NULL AND expires_at>clock_timestamp()
          AND node_uids && ids AND id IS DISTINCT FROM own_link
      UNION ALL
      SELECT 'key',id,unnest(node_uids) FROM auth.summary_keys
        WHERE issued_at IS NOT NULL AND revoked_at IS NULL AND suspended_at IS NULL
          AND expires_at>clock_timestamp() AND node_uids && ids
    ) x WHERE uid=ANY(ids)
$$;
CREATE FUNCTION completion.versions_for(ids uuid[]) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(version::text,',' ORDER BY uid) FROM enrollment.targets
    WHERE uid=ANY(ids) HAVING count(*)=cardinality(ids)
$$;

-- Capture alongside the HMAC approval, while its ordered locks are held.
-- Nothing outside the approving application needs its HMAC secret.
CREATE FUNCTION completion.freeze(job uuid, expected_versions text, expected_overlaps jsonb,
    policy_version integer, granted_scope text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  INSERT INTO completion.approved
    SELECT r.id,r.owner_id,r.session_hash,r.deadline,j.proof,j.approved_scope,v.node_uids,
      v.expires_ms,expected_versions,expected_overlaps,policy_version,granted_scope
    FROM enrollment.jobs j JOIN enrollment.requests r ON r.id=j.request_id
      JOIN enrollment.reviews v ON v.proof=j.proof AND v.request_id=r.id
    WHERE r.id=job AND r.consumed IS NOT NULL AND v.operation='register'
      AND v.actor=r.owner_id AND v.session_hash=r.session_hash
      AND j.leaf IS NULL AND j.connection_id IS NULL
      AND policy_version=1 AND granted_scope='status.summary.read'
      AND completion.versions_for(v.node_uids)=expected_versions
      AND completion.overlaps_for(v.node_uids)=expected_overlaps;
  IF NOT FOUND THEN RAISE EXCEPTION 'stale approval'; END IF;
END $$;

-- Resolve under the job lock. A second caller must read the committed link
-- before considering the first-use membership versions (our own insert changes them).
CREATE FUNCTION completion.resolve(peer_digest text, leaf_digest text, create_link boolean)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE
  job uuid;
  linked uuid;
  a completion.approved%ROWTYPE;
  r enrollment.requests%ROWTYPE;
  is_new boolean;
  session_end timestamptz;
  expiry timestamptz;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN RETURN 'denied'; END IF;
  SELECT j.request_id INTO job FROM enrollment.jobs j JOIN enrollment.requests q ON q.id=j.request_id
    WHERE j.leaf=leaf_digest AND q.peer=peer_digest FOR UPDATE OF j;
  IF NOT FOUND THEN RETURN 'denied'; END IF;
  SELECT * INTO STRICT a FROM completion.approved WHERE request_id=job;
  SELECT * INTO STRICT r FROM enrollment.requests WHERE id=job;
  SELECT connection_id INTO linked FROM enrollment.jobs WHERE request_id=job;
  is_new := linked IS NULL;
  expiry := to_timestamp(a.expires_ms/1000.0);

  PERFORM 1 FROM enrollment.jobs j
    JOIN enrollment.reviews v ON v.proof=j.proof AND v.request_id=j.request_id
    JOIN signing.queue q ON q.request_id=j.request_id
    JOIN signing.reservations b ON b.request_id=j.request_id
    JOIN signing.results s ON s.request_id=j.request_id
    JOIN signing.root ca ON ca.fingerprint=b.issuer
    JOIN enrollment.proof_policy p ON p.id=1 AND p.issuer_hash=ca.fingerprint
    WHERE j.request_id=job AND j.proof=a.proof AND j.approved_scope=a.scope_hash
      AND r.consumed IS NOT NULL AND v.used IS NOT NULL AND v.operation='register'
      AND v.actor=a.owner_id AND r.owner_id=a.owner_id AND v.session_hash=a.session_hash
      AND r.session_hash=a.session_hash AND r.deadline=a.deadline
      AND v.node_uids=a.nodes AND v.expires_ms=a.expires_ms
      AND r.issuer_hash=b.issuer AND p.issuance_version=r.issuance_version
      AND p.expires_sec*1000>=a.expires_ms AND r.proof_version=1 AND q.versions=a.versions
      AND s.leaf=j.leaf AND j.leaf=leaf_digest AND r.peer=peer_digest
      AND q.digest=encode(sha256(convert_to(concat_ws('|','dorack/issue/v1',r.installation,r.id,
        a.scope_hash,r.csr_hash,r.peer,r.proof_version,r.issuance_version,r.issuer_hash,
        r.generation,r.epoch,floor(extract(epoch FROM r.deadline)*1000)::bigint,a.expires_ms),'UTF8')),'hex')
      AND NOT EXISTS (SELECT FROM signing.abandoned WHERE request_id=job)
      AND EXISTS (SELECT FROM pickup.challenges c JOIN pickup.releases d ON d.challenge_id=c.id
        WHERE c.request_id=job AND c.leaf=j.leaf AND c.consumed IS NOT NULL)
      AND (SELECT count(*) FROM enrollment.audit WHERE subject=job AND actor=a.owner_id
        AND event IN ('approved','issued'))=2
    FOR SHARE OF p;
  IF NOT FOUND THEN RETURN 'denied'; END IF;

  -- Do not hold the shared control lock while waiting on a writer.
  IF NOT EXISTS (SELECT FROM auth.summary_control WHERE id=1 AND installation=r.installation
    AND stop_generation=r.generation AND (NOT is_new OR
      (NOT registration_locked AND registration_epoch=r.epoch))) THEN RETURN 'denied'; END IF;
  IF is_new THEN
    SELECT expires_at INTO session_end FROM auth.sessions
      WHERE user_id=a.owner_id AND token_hash=a.session_hash FOR SHARE;
    IF NOT FOUND OR least(session_end,a.deadline)<=clock_timestamp() THEN RETURN 'denied'; END IF;
  END IF;
  PERFORM id FROM auth.users WHERE id=a.owner_id FOR SHARE;
  IF NOT FOUND THEN RETURN 'denied'; END IF;
  PERFORM uid FROM inventory.nodes WHERE uid=ANY(a.nodes) AND archived_at IS NULL ORDER BY uid FOR SHARE;
  IF NOT FOUND OR (SELECT count(*) FROM inventory.nodes WHERE uid=ANY(a.nodes)
      AND archived_at IS NULL)<>cardinality(a.nodes) THEN RETURN 'denied'; END IF;
  IF is_new THEN
    PERFORM uid FROM enrollment.targets WHERE uid=ANY(a.nodes) ORDER BY uid FOR UPDATE;
    IF completion.versions_for(a.nodes) IS DISTINCT FROM a.versions OR
       completion.overlaps_for(a.nodes) IS DISTINCT FROM a.overlap_set OR
       EXISTS (SELECT FROM enrollment.audit WHERE subject=job AND event='activated') THEN
      RETURN 'denied';
    END IF;
    IF create_link THEN
      INSERT INTO auth.mcp_connections(issuer_id,peer_hash,leaf_hash,scope,policy_version,
          node_uids,expires_at,approved_generation)
        VALUES (a.owner_id,r.peer,leaf_digest,a.scope,a.policy,a.nodes,expiry,r.generation)
        RETURNING id INTO linked;
      UPDATE enrollment.jobs SET connection_id=linked WHERE request_id=job AND connection_id IS NULL;
      IF NOT FOUND THEN RAISE EXCEPTION 'inconsistent completion'; END IF;
      INSERT INTO enrollment.audit(event,subject,actor) VALUES('activated',job,a.owner_id);
      -- A prior grant can expire during the audit wait without a version bump.
      IF completion.overlaps_for(a.nodes,linked) IS DISTINCT FROM a.overlap_set THEN
        RAISE EXCEPTION 'stale approval' USING ERRCODE='P0502';
      END IF;
    END IF;
  ELSE
    PERFORM g.id FROM auth.mcp_connections g JOIN enrollment.audit e
      ON e.subject=job AND e.event='activated' AND e.actor=a.owner_id
      WHERE g.id=linked AND g.peer_hash=r.peer AND g.leaf_hash=leaf_digest
        AND g.issuer_id=a.owner_id AND g.node_uids=a.nodes AND g.expires_at=expiry
        AND g.scope=a.scope AND g.policy_version=a.policy AND g.approved_generation=r.generation
        AND g.revoked_at IS NULL AND g.suspended_at IS NULL FOR SHARE OF g;
    IF NOT FOUND THEN RETURN 'denied'; END IF;
  END IF;

  -- A stop may win while the audit insert waits. The caller commits only
  -- pending/complete, and also checks the socket before releasing the transaction.
  PERFORM 1 FROM auth.summary_control WHERE id=1 AND installation=r.installation
    AND stop_generation=r.generation AND (NOT is_new OR
      (NOT registration_locked AND registration_epoch=r.epoch)) FOR SHARE;
  IF NOT FOUND OR expiry<=clock_timestamp() OR
     (is_new AND least(session_end,a.deadline)<=clock_timestamp()) THEN
    RAISE EXCEPTION 'invalidated' USING ERRCODE='P0502';
  END IF;
  RETURN CASE WHEN linked IS NULL THEN 'pending' ELSE 'complete' END;
END $$;
CREATE FUNCTION completion.confirm(text,text) RETURNS text LANGUAGE sql SECURITY DEFINER
  SET search_path=pg_catalog,pg_temp AS 'SELECT completion.resolve($1,$2,true)';
CREATE FUNCTION completion.status(text,text) RETURNS text LANGUAGE sql SECURITY DEFINER
  SET search_path=pg_catalog,pg_temp AS 'SELECT completion.resolve($1,$2,false)';
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA completion FROM PUBLIC;
GRANT EXECUTE ON FUNCTION completion.freeze(uuid,text,jsonb,integer,text) TO registration_app;
GRANT EXECUTE ON FUNCTION completion.confirm(text,text),completion.status(text,text) TO completion_app;
RESET ROLE;
COMMIT;
