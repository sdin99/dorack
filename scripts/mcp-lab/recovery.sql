-- Fault coordination only. The signer sees scenario numbers and counts,
-- never the administrator connection, review data or a client-supplied job.
BEGIN;
CREATE TABLE signing.trials (
  step integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  mode text NOT NULL CHECK (mode IN
    ('normal','rollback','race','reserved','signed','disconnect','late','lost','exit')),
  claims integer, calls integer, replies integer
);
GRANT SELECT, UPDATE(claims,calls,replies) ON signing.trials TO mcp_signer;

-- By default these gates are open. The trusted test harness can hold the
-- matching exclusive advisory lock to pause a transaction at a known point.
CREATE FUNCTION signing.barrier() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock_shared(TG_ARGV[0]::integer);
  RETURN NEW;
END $$;
CREATE TRIGGER before_claim BEFORE INSERT ON signing.reservations
  FOR EACH ROW EXECUTE FUNCTION signing.barrier('52431');
CREATE TRIGGER before_commit AFTER INSERT ON signing.results
  FOR EACH ROW EXECUTE FUNCTION signing.barrier('52432');
COMMIT;
