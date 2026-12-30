-- A disk that is nearly full, from when it was noticed until it has room again.
-- It is told of only once it has been so for a while, and then has `opened_at`.
CREATE TABLE monitoring.disk_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_uid uuid NOT NULL REFERENCES inventory.nodes(uid) ON DELETE CASCADE,
  -- The path. Empty for the disk of the system, which has had more than one name.
  disk text NOT NULL,
  -- What was read last.
  said jsonb NOT NULL,
  since timestamptz NOT NULL,
  seen_at timestamptz NOT NULL,
  opened_at timestamptz,
  -- Since when it has had room again.
  eased_at timestamptz,
  closed_at timestamptz
);
--> statement-breakpoint
CREATE UNIQUE INDEX disk_alerts_one_open ON monitoring.disk_alerts (node_uid, disk) WHERE closed_at IS NULL;
--> statement-breakpoint
-- `message` is what several disks of a server were told in together.
CREATE TABLE monitoring.disk_deliveries (
  alert_id uuid NOT NULL REFERENCES monitoring.disk_alerts(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES monitoring.channels(id) ON DELETE CASCADE,
  message uuid,
  opened_sent_at timestamptz,
  closed_sent_at timestamptz,
  PRIMARY KEY (alert_id, channel_id)
);
--> statement-breakpoint
-- `pulse` is the address of a service that notices when Dorack stops. It is
-- encrypted. Whether there is a newer version is only looked up when asked to.
ALTER TABLE monitoring.notify_settings
  ADD COLUMN pulse text,
  ADD COLUMN pulse_tried_at timestamptz,
  ADD COLUMN pulse_sent_at timestamptz,
  ADD COLUMN pulse_failing_since timestamptz,
  ADD COLUMN pulse_error text,
  ADD COLUMN version_check boolean NOT NULL DEFAULT false,
  ADD COLUMN version_checked_at timestamptz,
  ADD COLUMN version_found jsonb;
