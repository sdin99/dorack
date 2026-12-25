-- Failures with one cause, and the messages about them.
CREATE TABLE monitoring.outages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  node_uid uuid NOT NULL,
  check_key text NOT NULL,
  opened jsonb NOT NULL,
  closed jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  recovered_at timestamptz,
  closed_at timestamptz
);
--> statement-breakpoint
CREATE UNIQUE INDEX outages_one_open_cause ON monitoring.outages (node_uid, check_key) WHERE closed_at IS NULL;
--> statement-breakpoint
ALTER TABLE monitoring.alerts ADD COLUMN outage_id uuid REFERENCES monitoring.outages(id) ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX alerts_outage_idx ON monitoring.alerts (outage_id);
--> statement-breakpoint
-- The secret is encrypted with a key made from DORACK_AUTH_SECRET.
CREATE TABLE monitoring.channels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL,
  name text NOT NULL,
  secret text NOT NULL,
  tags jsonb,
  lang text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_sent_at timestamptz,
  failures integer NOT NULL DEFAULT 0,
  failing_since timestamptz,
  error text,
  next_try_at timestamptz
);
--> statement-breakpoint
CREATE TABLE monitoring.deliveries (
  outage_id uuid NOT NULL REFERENCES monitoring.outages(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES monitoring.channels(id) ON DELETE CASCADE,
  opened_sent_at timestamptz,
  closed_sent_at timestamptz,
  PRIMARY KEY (outage_id, channel_id)
);
--> statement-breakpoint
CREATE TABLE monitoring.notify_settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  base_url text
);
