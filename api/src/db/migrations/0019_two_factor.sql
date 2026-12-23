-- The second step of signing in. No row means it is off. The authenticator key
-- is encrypted, and recovery codes are kept only as hashes until each is used.
CREATE TABLE auth.two_factor (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  secret text NOT NULL,
  recovery text[] NOT NULL,
  last_step bigint NOT NULL,
  enabled_at timestamptz NOT NULL DEFAULT now(),
  failures integer NOT NULL DEFAULT 0,
  failed_at timestamptz
);
