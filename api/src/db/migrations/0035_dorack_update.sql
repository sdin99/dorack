-- The last update of Dorack that somebody began on its page, and how it ended. It
-- is written before the backup, so the version that comes back knows of it too.
ALTER TABLE monitoring.notify_settings ADD COLUMN dorack_update jsonb;
