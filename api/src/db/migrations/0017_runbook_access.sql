-- Existing authorizations, including their refresh tokens, remain summary-only.
ALTER TABLE auth.ai_requests ADD COLUMN books boolean NOT NULL DEFAULT false;
--> statement-breakpoint
ALTER TABLE auth.ai_links
  ADD COLUMN books boolean NOT NULL DEFAULT false,
  ADD COLUMN book_policy jsonb,
  ADD COLUMN book_revision uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD CONSTRAINT scoped_books CHECK (books OR book_policy IS NULL);
--> statement-breakpoint
-- Record only the reviewed plain text delta. No copy of hidden Markdown or credentials.
CREATE TABLE docs.ai_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  connection_id uuid NOT NULL REFERENCES auth.ai_links(connection_id),
  policy_revision uuid NOT NULL,
  request_hash text NOT NULL,
  payload_hash text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('create','edit')),
  state text NOT NULL CHECK (state IN ('pending','applied','rejected','reverted')),
  runbook_uid uuid,
  base_revision uuid,
  applied_revision uuid,
  title text NOT NULL,
  original text NOT NULL,
  replacement text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (connection_id, request_hash)
);
--> statement-breakpoint
CREATE INDEX ai_changes_history ON docs.ai_changes(connection_id, created_at DESC);
--> statement-breakpoint
CREATE TABLE auth.ai_book_calls (
  connection_id uuid NOT NULL REFERENCES auth.ai_links(connection_id),
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  tool text NOT NULL
);
--> statement-breakpoint
CREATE INDEX ai_book_calls_time ON auth.ai_book_calls(at);
