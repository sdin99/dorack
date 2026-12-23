import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import postgres from "postgres";
import { DATABASE_URL } from "../dist/lib/env.js";
import { runMigrations } from "../dist/db/migrate.js";
import { createSession } from "../dist/lib/session.js";
import { SESSION_COOKIE } from "../dist/lib/cookie.js";

assert.equal(process.env.LAB_DISPOSABLE, "local-only");
const db = new URL(DATABASE_URL);
assert.equal(db.host, "db:5432");
assert.equal(db.pathname, "/api_lab_test");
assert.equal(db.username, "api_lab");
export const sql = postgres(DATABASE_URL, { max: 4, prepare: false, onnotice() {} });
export const uid = i => "00000000-0000-4000-8000-" + String(i).padStart(12, "0");
export const preview = small => "/api/summary-keys/" + uid(small ? 9001 : 9002) + "/preview";
export async function init() {
  const [info] = await sql`select current_database() as db, current_user as role,
    current_setting('server_version') as version, to_regnamespace('inventory') as existing`;
  assert.equal(info.db, "api_lab_test");
  assert.equal(info.role, "api_lab");
  assert.equal(info.existing, null, "Requires a fresh, empty lab database");
  await runMigrations();
  await sql`create extension pg_stat_statements`;
  return info.version;
}
export function expected(n) {
  const counts = { ok: 0, warn: 0, err: 0, unknown: 0, unmonitored: 0, maintenance: 0 };
  for (let i = 0; i < n; i++) counts[["ok","warn","err","unknown","unmonitored","maintenance","err","ok"][i%8]]++;
  return counts;
}
function metadata(i, now) {
  const probe = { type: "tcp", port: 5432 };
  const sample = (status, age = 1000) => ({ status, lastCheckedAt: new Date(now - age).toISOString() });
  const single = (status, age) => ({ probe, observed: { health: sample(status, age) } });
  switch (i % 8) {
    case 1: return single("warn");
    case 2: return single("err");
    case 3: return single("ok", 3600000);
    case 4: return {};
    case 5: return { ...single("err"), maintenance: true };
    case 6: return {
      probe, softwareProbes: { a: probe, b: probe },
      observed: { health: sample("ok"), software: { a: { health: sample("err") }, b: { health: sample("err") } } },
    };
    default: return single("ok");
  }
}

export async function reset(size) {
  assert([100, 1000].includes(size));
  const now = Date.now();
  const nodes = Array.from({ length: size * 11 / 10 }, (_, i) => ({
    id: "vm-" + i, uid: uid(i), name: "가상 서버 " + i, type: "vm",
    archived_at: i < size ? null : new Date(now).toISOString(), meta: sql.json(metadata(i, now)),
    position: sql.json({ x: i % 10 + 0.5, y: i * 2 }), tags: sql.json(["lab"]),
  }));
  const edges = Array.from({ length: 2 * size }, (_, i) => ({
    id: uid(10000 + i), source_id: "vm-" + (i % size),
    target_id: "vm-" + ((i + (i < size ? 1 : 2)) % size), type: "depends",
  }));
  await sql.begin(async tx => {
    await tx`truncate docs.runbook_preparations, auth.sessions, auth.summary_keys, auth.two_factor, auth.users,
      monitoring.agents, monitoring.agent_enrollments, inventory.node_writes, inventory.edges, inventory.nodes`;
    await tx`insert into auth.users(id,username,password_hash) values
      (${uid(8000)},'owner','disabled'),(${uid(8001)},'other','disabled')`;
    await tx`insert into inventory.nodes ${tx(nodes)}`;
    await tx`insert into inventory.edges ${tx(edges)}`;
    for (const small of [true, false]) {
      const ids = nodes.slice(0, small ? 8 : size).map(n => n.uid);
      await tx`insert into auth.summary_keys(id,issuer_id,name,scope,policy_version,node_uids,
        preview_until,issued_at,key_hash,expires_at)
        values (${uid(small ? 9001 : 9002)},${uid(8000)},'synthetic','status.summary.read',1,
          ${tx.array(ids)}::uuid[],now(),now(),${randomBytes(32).toString("hex")},now()+interval '1 day')`;
    }
  });
  const cookie = await session(8000);
  await sql`analyze inventory.nodes`;
  await sql`analyze inventory.edges`;
  await sql`analyze auth.summary_keys`;
  return cookie;
}
export async function session(i) { return SESSION_COOKIE + "=" + await createSession(uid(i)); }
