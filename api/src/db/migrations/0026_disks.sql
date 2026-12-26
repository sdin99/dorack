-- The disks of a server. How full the one of the system is stays in `usage`,
-- where it was before there were others, so that an older version finds it.
CREATE TABLE monitoring.disks (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  node_uid uuid NOT NULL REFERENCES inventory.nodes(uid) ON DELETE CASCADE,
  -- /srv/photo, or D: on Windows.
  path text NOT NULL,
  label text,
  system boolean NOT NULL,
  seen_at timestamptz NOT NULL,
  UNIQUE (node_uid, path)
);
--> statement-breakpoint
-- `step` is how many minutes one row stands for: ten, an hour, or a day.
-- Percent, and the total in GiB.
CREATE TABLE monitoring.disk_usage (
  disk_id integer NOT NULL REFERENCES monitoring.disks(id) ON DELETE CASCADE,
  step smallint NOT NULL,
  at timestamptz NOT NULL,
  used real NOT NULL,
  total real,
  PRIMARY KEY (disk_id, step, at)
);
