-- The account that sends all mail. Encrypted with a key made from DORACK_AUTH_SECRET.
ALTER TABLE monitoring.notify_settings ADD COLUMN mail text;
