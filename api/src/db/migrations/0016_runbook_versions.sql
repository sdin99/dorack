-- Working copies remain file-backed. Their identities do not follow a reused slug.
ALTER TABLE docs.runbooks
  ADD COLUMN version_uid uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  ADD COLUMN draft_revision uuid NOT NULL DEFAULT gen_random_uuid();
--> statement-breakpoint
CREATE FUNCTION docs.track_runbook_draft() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.version_uid := OLD.version_uid;
  -- A watcher echo or a startup scan can update updated_at without an edit.
  IF (NEW.id, NEW.title, NEW.category, NEW.status, NEW.summary, NEW.markdown, NEW.node_refs, NEW.meta)
    IS DISTINCT FROM (OLD.id, OLD.title, OLD.category, OLD.status, OLD.summary, OLD.markdown, OLD.node_refs, OLD.meta) THEN
    NEW.draft_revision := gen_random_uuid();
  ELSE
    NEW.draft_revision := OLD.draft_revision;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER track_runbook_draft BEFORE UPDATE ON docs.runbooks
  FOR EACH ROW EXECUTE FUNCTION docs.track_runbook_draft();
--> statement-breakpoint
CREATE TABLE docs.runbook_versions (
  runbook_uid uuid NOT NULL REFERENCES docs.runbooks(version_uid) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 0),
  draft_revision uuid NOT NULL,
  snapshot jsonb NOT NULL,
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  blocks jsonb NOT NULL,
  bindings jsonb NOT NULL,
  confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  confirmed_by uuid NOT NULL,
  PRIMARY KEY (runbook_uid, version)
);
--> statement-breakpoint
CREATE FUNCTION docs.reject_version_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'A confirmed runbook version cannot be edited';
END $$;
--> statement-breakpoint
CREATE TRIGGER immutable_runbook_version BEFORE UPDATE ON docs.runbook_versions
  FOR EACH ROW EXECUTE FUNCTION docs.reject_version_change();
--> statement-breakpoint
-- Private staging only. A preparation is never a grant or an MCP resource.
CREATE TABLE docs.runbook_preparations (
  runbook_uid uuid NOT NULL,
  version integer NOT NULL,
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  revision uuid NOT NULL DEFAULT gen_random_uuid(),
  copy jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (runbook_uid, owner_id),
  FOREIGN KEY (runbook_uid, version) REFERENCES docs.runbook_versions(runbook_uid, version) ON DELETE CASCADE
);
