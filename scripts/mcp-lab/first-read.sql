-- Disposable loopback readers and an independent, non-listening reviewer.
BEGIN;
CREATE ROLE mcp_reader LOGIN NOINHERIT;
GRANT USAGE ON SCHEMA auth,inventory TO mcp_reader;
GRANT SELECT ON auth.mcp_connections,auth.mcp_sessions TO mcp_reader;
GRANT SELECT(id,paused,revision,stop_generation),UPDATE(revision)
  ON auth.summary_control TO mcp_reader;
GRANT SELECT(id),UPDATE(id) ON auth.users TO mcp_reader;
GRANT SELECT(uid,meta,archived_at),UPDATE(uid) ON inventory.nodes TO mcp_reader;
GRANT UPDATE(attempt_times,last_used_at) ON auth.mcp_connections TO mcp_reader;
GRANT INSERT,UPDATE(expires_at) ON auth.mcp_sessions TO mcp_reader;
GRANT INSERT,SELECT(connection_id,revision,reason,minute,attempts,occurred_at),UPDATE(attempts,occurred_at)
  ON auth.mcp_reads TO mcp_reader;

CREATE ROLE mcp_reviewer NOLOGIN NOINHERIT;
GRANT USAGE ON SCHEMA auth,inventory TO mcp_reviewer;
GRANT SELECT(id),UPDATE(id) ON auth.users TO mcp_reviewer;
GRANT SELECT(token_hash,user_id,expires_at),UPDATE(expires_at) ON auth.sessions TO mcp_reviewer;
GRANT SELECT(uid,archived_at),UPDATE(uid) ON inventory.nodes TO mcp_reviewer;
GRANT SELECT(id,paused,revision,stop_generation),UPDATE(revision) ON auth.summary_control TO mcp_reviewer;
GRANT SELECT,UPDATE(approved_generation) ON auth.mcp_connections TO mcp_reviewer;
GRANT INSERT ON auth.mcp_actions TO mcp_reviewer;

-- SELECT FOR SHARE/UPDATE needs one column with UPDATE privilege.
-- Deny every actual rewrite on lock-only tables and protect successful audits.
CREATE FUNCTION auth.reader_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user IN ('mcp_reader','mcp_reviewer') THEN
    IF TG_TABLE_NAME='mcp_reads' THEN
      IF OLD.reason<>'ok' AND NEW.attempts=OLD.attempts+1 THEN RETURN NEW; END IF;
    END IF;
    RAISE EXCEPTION 'read only' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER reader_guard BEFORE UPDATE ON auth.users FOR EACH ROW EXECUTE FUNCTION auth.reader_guard();
CREATE TRIGGER reader_guard BEFORE UPDATE ON auth.sessions FOR EACH ROW EXECUTE FUNCTION auth.reader_guard();
CREATE TRIGGER reader_guard BEFORE UPDATE ON auth.summary_control FOR EACH ROW EXECUTE FUNCTION auth.reader_guard();
CREATE TRIGGER reader_guard BEFORE UPDATE ON inventory.nodes FOR EACH ROW EXECUTE FUNCTION auth.reader_guard();
CREATE TRIGGER reader_guard BEFORE UPDATE ON auth.mcp_sessions FOR EACH ROW EXECUTE FUNCTION auth.reader_guard();
CREATE TRIGGER reader_guard BEFORE UPDATE ON auth.mcp_reads FOR EACH ROW EXECUTE FUNCTION auth.reader_guard();
REVOKE ALL ON FUNCTION auth.reader_guard() FROM PUBLIC;
COMMIT;
