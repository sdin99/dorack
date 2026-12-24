-- Disposable 05-A4-2a only. NULL represents a pre-pin connection.
ALTER TABLE auth.mcp_connections ADD COLUMN leaf_hash text UNIQUE
  CHECK (leaf_hash ~ '^[0-9a-f]{64}$');

CREATE FUNCTION auth.protect_mcp_leaf() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.leaf_hash IS DISTINCT FROM NEW.leaf_hash THEN
    RAISE EXCEPTION 'Immutable MCP certificate';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER protect_mcp_leaf BEFORE UPDATE ON auth.mcp_connections
  FOR EACH ROW EXECUTE FUNCTION auth.protect_mcp_leaf();
