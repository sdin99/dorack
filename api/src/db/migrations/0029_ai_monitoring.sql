-- What an AI connection may read of the monitoring. NULL is nothing, which is
-- what every connection starts with, those from before as well.
ALTER TABLE auth.ai_links
  ADD COLUMN watch_policy jsonb,
  ADD COLUMN watch_revision uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN watch_times bigint[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT scoped_watch CHECK (books OR watch_policy IS NULL);
