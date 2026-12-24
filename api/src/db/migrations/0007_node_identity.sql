-- Existing rows receive distinct UUIDs. Keep the old string key and public URLs.
ALTER TABLE "inventory"."nodes" ADD COLUMN "uid" uuid DEFAULT gen_random_uuid() NOT NULL;
--> statement-breakpoint
ALTER TABLE "inventory"."nodes" ADD CONSTRAINT "nodes_uid_unique" UNIQUE("uid");
--> statement-breakpoint
ALTER TABLE "inventory"."nodes" ADD COLUMN "archived_at" timestamp with time zone;
