-- What a week or a month looked like. A report stays when the records it was
-- made from are gone. One without content was deleted, and is not made again.
CREATE TABLE monitoring.reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL,
  day date NOT NULL,
  zone text NOT NULL,
  content jsonb,
  made_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind, day)
);
--> statement-breakpoint
-- No report is made before somebody's browser has said which time zone it is.
ALTER TABLE monitoring.settings
  ADD COLUMN reports boolean NOT NULL DEFAULT true,
  ADD COLUMN report_hour smallint NOT NULL DEFAULT 8 CHECK (report_hour BETWEEN 0 AND 23),
  ADD COLUMN report_zone text;
