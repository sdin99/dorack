ALTER TABLE "monitoring"."alerts"
  ADD COLUMN "node_uid" uuid,
  ADD COLUMN "check_key" text,
  ADD COLUMN "incident_id" uuid,
  ADD COLUMN "event_kind" text,
  ADD COLUMN "closed_at" timestamp with time zone;
--> statement-breakpoint
CREATE UNIQUE INDEX "alerts_one_open_check" ON "monitoring"."alerts" ("node_uid","check_key")
  WHERE "event_kind" = 'opened' AND "closed_at" IS NULL;
--> statement-breakpoint
CREATE INDEX "alerts_created_idx" ON "monitoring"."alerts" ("created_at");
