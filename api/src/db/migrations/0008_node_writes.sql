CREATE TABLE "inventory"."node_writes" (
  "key" uuid PRIMARY KEY NOT NULL,
  "fingerprint" text NOT NULL,
  "result" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "node_writes_created_at_idx" ON "inventory"."node_writes" USING btree ("created_at");
