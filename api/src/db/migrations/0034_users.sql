-- Who may do what. Whoever has an account already set this installation up.
ALTER TABLE auth.users
  ADD COLUMN role text NOT NULL DEFAULT 'admin' CHECK (role IN ('admin', 'editor', 'viewer')),
  ADD COLUMN suspended_at timestamptz,
  ADD COLUMN member_hash text,
  ADD COLUMN seen_at timestamptz;
--> statement-breakpoint
-- An older version knows no roles and lets everybody do everything. It only looks
-- at password_hash, so nobody but an admin has one there.
ALTER TABLE auth.users ADD CONSTRAINT users_member_password
  CHECK ((role = 'admin' AND suspended_at IS NULL AND member_hash IS NULL) OR password_hash = '!');
--> statement-breakpoint
ALTER TABLE auth.sessions
  ADD COLUMN device text,
  ADD COLUMN seen_at timestamptz;
--> statement-breakpoint
CREATE INDEX sessions_user_idx ON auth.sessions (user_id);
--> statement-breakpoint
-- A link to choose a password with, once. One for each person, the last one made.
CREATE TABLE auth.invites (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL
);
--> statement-breakpoint
-- What people did, by the names of things and never by their values. The person
-- is no reference, because this stays when the account is gone.
CREATE TABLE auth.activity (
  position bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  user_id uuid NOT NULL,
  who text NOT NULL,
  -- The app that did it for them.
  via text,
  action text NOT NULL,
  target text,
  detail jsonb
);
--> statement-breakpoint
CREATE INDEX activity_at_idx ON auth.activity (at);
--> statement-breakpoint
CREATE INDEX activity_user_idx ON auth.activity (user_id, position);
--> statement-breakpoint
-- An AI connection or an API key goes no further than the admin who made it. This
-- cannot be taken back, also not by an older version.
CREATE FUNCTION auth.suspend_user_grants() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE auth.mcp_connections SET suspended_at = clock_timestamp()
    WHERE issuer_id = OLD.id AND suspended_at IS NULL AND revoked_at IS NULL;
  UPDATE auth.summary_keys SET suspended_at = clock_timestamp()
    WHERE issuer_id = OLD.id AND suspended_at IS NULL AND revoked_at IS NULL;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER suspend_member_grants AFTER UPDATE OF role, suspended_at ON auth.users FOR EACH ROW
  WHEN (OLD.role = 'admin' AND OLD.suspended_at IS NULL AND (NEW.role <> 'admin' OR NEW.suspended_at IS NOT NULL))
  EXECUTE FUNCTION auth.suspend_user_grants();
--> statement-breakpoint
CREATE TRIGGER suspend_gone_grants AFTER DELETE ON auth.users
  FOR EACH ROW EXECUTE FUNCTION auth.suspend_user_grants();
