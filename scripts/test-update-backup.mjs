// The backup before a new version starts on Kubernetes (deploy/backup/backup.sh),
// with stand-ins for pg_dump and pg_isready.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = mkdtempSync(join(tmpdir(), "dorack-backup-")), at = (...names) => join(root, ...names), SCRIPT = fileURLToPath(new URL("../deploy/backup/backup.sh", import.meta.url));
for (const name of ["bin", "backups", "runbooks", "next"]) mkdirSync(at(name));
const program = (name, text) => { writeFileSync(at("bin", name), "#!/bin/sh\n" + text + "\n"); chmodSync(at("bin", name), 0o755); };
const works = `[ "$1" = --version ] && { echo "pg_dump (PostgreSQL) 17.12"; exit; }\necho "$PGUSER $PGPASSWORD $PGHOST $PGPORT $PGDATABASE $1" >"$3"`;
program("pg_dump", works); program("pg_isready", "exit 0");
writeFileSync(at("runbooks", "one.md"), "# One\n"); mkdirSync(at("runbooks", "lost+found"));

const kept = () => readdirSync(at("backups")).filter(name => name.startsWith("20")).sort();
/** Dorack ran as this version, some seconds ago. */
const ran = (version, seconds, lines = ["db.example.com", "5433", "dorack"]) => {
  writeFileSync(at("backups/.dorack/running"), [version, ...lines, ""].join("\n"));
  const time = Date.now() / 1000 - seconds; utimesSync(at("backups/.dorack/running"), time, time);
};
const start = (next, more = {}) => {
  writeFileSync(at("next/distribution.json"), JSON.stringify({ version: next, publicSource: "" }, null, 2) + "\n");
  const { status, stdout, stderr } = spawnSync("sh", [SCRIPT], { encoding: "utf8", env: { PATH: at("bin") + delimiter + process.env.PATH, POSTGRES_USERNAME: "lab", POSTGRES_PASSWORD: "p'w d", BACKUPS: at("backups"), RUNBOOKS: at("runbooks"), NEXT: at("next/distribution.json"), TRIES: "1", ...more } });
  return { ok: status === 0, said: stdout + stderr };
};

try {
  assert.match(start("0.24.0").said, /nothing to back up/);
  assert.equal(readFileSync(at("backups/.dorack/pg_dump"), "utf8"), "17\n");
  ran("0.24.0", 500);
  assert.match(start("0.24.0").said, /0\.24\.0 starts again/);
  assert.deepEqual(kept(), []);

  // A new version: what the one before used is saved, not what the overlay says now.
  assert.match(start("0.25.0").said, /0\.24\.0 → 0\.25\.0[^]*saved in \d{8}-\d{6}-v0\.24\.0\n/);
  const [first] = kept();
  assert.equal(readFileSync(at("backups", first, "dorack.dump"), "utf8"), "lab p'w d db.example.com 5433 dorack -Fc\n");
  assert.deepEqual(execFileSync("tar", ["-tf", "runbooks.tar"], { cwd: at("backups", first), encoding: "utf8" }).trim().split("\n").sort(), ["./", "./one.md"]);
  // It stopped at once, and is started again: the good backup stays the last one.
  assert.match(start("0.25.0").said, new RegExp(first + " was made after 0\\.24\\.0 ran"));
  assert.deepEqual(kept(), [first]);
  // Back to the one before: nothing to wait for.
  assert.match(start("0.24.0").said, /starts again/);

  // Only the last three are kept.
  for (const [i, name] of ["20260101-000000-v0.1.0", "20260102-000000-v0.2.0", "20260103-000000-v0.3.0"].entries()) { mkdirSync(at("backups", name)); utimesSync(at("backups", name), i + 1, i + 1); }
  rmSync(at("backups", first), { recursive: true });
  ran("0.25.0", 400);
  assert.ok(start("0.26.0").ok);
  assert.deepEqual(kept().slice(0, 2), ["20260102-000000-v0.2.0", "20260103-000000-v0.3.0"]);
  assert.equal(kept().length, 3);
  const before = kept();

  // Without a backup the new version does not start, and nothing is lost.
  ran("0.26.0", -100);
  const stops = (why, more) => { const { ok, said } = start("0.27.0", more); assert.equal(ok, false); assert.match(said, why); assert.match(said, /does not start without a backup/); assert.deepEqual(kept(), before); assert.ok(!existsSync(at("backups/.part"))); };
  program("pg_dump", `[ "$1" = --version ] && { echo "pg_dump (PostgreSQL) 17.12"; exit; }\necho half >"$3"; echo "server version mismatch" >&2; exit 1`);
  stops(/server version mismatch[^]*it did not work/);
  program("pg_dump", works); program("pg_isready", "exit 2");
  stops(/the database at db\.example\.com does not answer/);
  program("pg_isready", "exit 0");
  writeFileSync(at("backups/.dorack/running"), "0.26.0\n");
  stops(/is not complete/);

  // Whatever is written there stays data.
  ran("$(touch owned)/../../x", -100, ["`touch owned`; touch owned", "5432", "$(touch owned)"]);
  assert.match(start("0.27.0").said, /-unknown\n/);
  assert.ok(!existsSync(at("owned")) && !existsSync("owned"));
  // A build of a branch has a name instead of a number.
  ran("sha-1a2b3c4", -200);
  assert.match(start("0.27.0").said, /-sha-1a2b3c4\n/);
} finally { rmSync(root, { recursive: true, force: true }); }
console.log("the backup before an update: ok");
