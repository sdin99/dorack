-- What a mail connection gets: outages, the reports of a week, those of a month.
-- Null means outages alone, as before.
ALTER TABLE monitoring.channels ADD COLUMN gets jsonb;
--> statement-breakpoint
-- Which reports still have to go out. The report itself stays without them.
CREATE TABLE monitoring.report_deliveries (
  report_id uuid NOT NULL REFERENCES monitoring.reports(id) ON DELETE CASCADE,
  channel_id uuid NOT NULL REFERENCES monitoring.channels(id) ON DELETE CASCADE,
  made_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  PRIMARY KEY (report_id, channel_id)
);
