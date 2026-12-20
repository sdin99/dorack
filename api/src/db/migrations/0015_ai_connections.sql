-- Keep remote OAuth tokens separate from the certificate-bound PC sessions.
CREATE TABLE auth.ai_gate (
  id integer PRIMARY KEY CHECK (id = 1),
  generation integer NOT NULL
);
--> statement-breakpoint
INSERT INTO auth.ai_gate SELECT 1, CASE WHEN paused THEN -1 ELSE stop_generation END
  FROM auth.summary_control WHERE id=1;
--> statement-breakpoint
CREATE TABLE auth.ai_requests (
  ticket text PRIMARY KEY,
  client_id text NOT NULL,
  redirect_uri text NOT NULL,
  challenge text NOT NULL,
  state text NOT NULL,
  generation integer NOT NULL,
  deadline timestamptz NOT NULL DEFAULT clock_timestamp() + interval '10 minutes'
);
--> statement-breakpoint
CREATE TABLE auth.ai_links (
  connection_id uuid PRIMARY KEY REFERENCES auth.mcp_connections(id),
  client_id text NOT NULL,
  redirect_uri text NOT NULL,
  challenge text NOT NULL,
  code_hash text UNIQUE,
  deadline timestamptz NOT NULL,
  revision integer NOT NULL,
  generation integer NOT NULL,
  refresh_hash text UNIQUE,
  access_hash text UNIQUE,
  access_until timestamptz,
  CHECK (code_hash IS NULL OR (refresh_hash IS NULL AND access_hash IS NULL))
);
--> statement-breakpoint
CREATE INDEX ai_requests_expiry ON auth.ai_requests(deadline);
--> statement-breakpoint
-- Detect replay after rotation without keeping any usable credentials.
CREATE TABLE auth.ai_rotations (
  spent_hash text PRIMARY KEY,
  connection_id uuid NOT NULL REFERENCES auth.ai_links(connection_id),
  expires_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE INDEX ai_rotations_expiry ON auth.ai_rotations(expires_at);
