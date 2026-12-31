-- The repository that a cluster is deployed from, for the links to its update pull
-- request (notify/overlay.ts). No token.
ALTER TABLE monitoring.notify_settings ADD COLUMN overlay jsonb;
