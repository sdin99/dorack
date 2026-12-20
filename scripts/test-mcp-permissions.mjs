// Run only via scripts/mcp-lab/permissions.ps1. The two reader processes
// have no listeners. Only the existing 04 admin routes run on loopback.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import postgres from "postgres";
import { createSession, destroySession } from "./dist/lib/session.js";
import { mcpSessionDigest } from "./dist/lib/mcp-reads.js";
import { issueMcpSession } from "./dist/lib/mcp-session.js";
import { previewMcpResume, resumeMcpConnection, stopMcpConnection } from "./dist/lib/mcp-control.js";
import { mcpSummary, pruneMcpHistory } from "./dist/lib/mcp-reads.js";

assert.equal(process.env.SUMMARY_TEST, "disposable");
assert.equal(process.env.POSTGRES_HOST, "postgres");
assert.equal(process.env.POSTGRES_DB, "summary_c1_test");
assert.equal(process.env.SORACK_SUMMARY_API_ENABLED, "false");
const sql = postgres({ host: "postgres", database: "summary_c1_test",
  username: process.env.POSTGRES_USERNAME, password: process.env.POSTGRES_PASSWORD, onnotice() {} });
const children = [];
const randomHash = () => randomBytes(32).toString("hex");
const status = async (request, expected) => {
  const r = await request;
  assert.equal(r.status, expected);
  if (expected !== 200) assert.deepEqual(Object.keys(r), ["status"]);
  return r;
};
const read = p => mcpSummary({ ...p, isOpen: () => true });
const generation = async () => (await sql`SELECT stop_generation FROM auth.summary_control`)[0].stop_generation;
async function node(id = randomUUID()) {
  const [n] = await sql`INSERT INTO inventory.nodes (id, name, type) VALUES (${id}, 'lab-only-name', 'vm')
    RETURNING id, uid`;
  return n;
}
async function connection(issuer, nodes, pin = randomHash()) {
  const [g] = await sql`INSERT INTO auth.mcp_connections
      (issuer_id, peer_hash, leaf_hash, scope, policy_version, node_uids, expires_at, approved_generation)
    VALUES (${issuer}, ${randomHash()}, ${pin}, 'status.summary.read', 1, ${nodes.map(n => n.uid)},
      clock_timestamp() + interval '1 hour', ${await generation()}) RETURNING id, peer_hash`;
  return { id: g.id, peerHash: g.peer_hash, leafHash: pin };
}
// Synthetic short sessions only. There is no product issuance code.
async function session(g, expired = false) {
  const { leafHash } = g;
  const token = "dorack_mcp_" + randomBytes(32).toString("base64url");
  await sql`INSERT INTO auth.mcp_sessions (token_hash, connection_id, revision, generation, issued_at, expires_at)
    SELECT ${mcpSessionDigest(leafHash, token)}, id, revision, approved_generation,
      clock_timestamp() - interval '2 minutes',
      clock_timestamp() + ${expired ? -1 : 2} * interval '1 minute'
    FROM auth.mcp_connections WHERE id = ${g.id}`;
  return { token, peerHash: g.peerHash, leafHash, expiresAtMs: Date.now() + 300_000 };
}
async function state(g) {
  return (await sql`SELECT revision, approved_generation, last_used_at, suspended_at,
    cardinality(attempt_times) AS used FROM auth.mcp_connections WHERE id = ${g.id}`)[0];
}
function reader() {
  const child = spawn(process.execPath, ["--input-type=module"], { stdio: ["pipe","ignore","inherit","ipc"] });
  children.push(child);
  child.stdin.end(`
    import { mcpSummary } from "./dist/lib/mcp-reads.js";
    process.on("message", async ({ id, ...peer }) => {
      const result = await mcpSummary({ ...peer, isOpen: () => true });
      process.send({ id, result });
    });
  `);
  const pending = new Map();
  child.on("message", ({ id, result }) => {
    pending.get(id)(result);
    pending.delete(id);
  });
  return credentials => new Promise((resolve, reject) => {
    const id = randomUUID();
    const timer = setTimeout(() => reject(Error("Reader timed out")), 12000);
    pending.set(id, result => { clearTimeout(timer); resolve(result); });
    child.send({ id, ...credentials });
  });
}
async function waitFor(check) {
  for (let i = 0; i < 200; ++i) {
    if (await check()) return;
    await delay(25);
  }
  throw Error("Timed out waiting for test barrier");
}

async function tests() {
  assert.equal((await sql`SELECT count(*)::int AS n FROM auth.mcp_connections`)[0].n, 0);
  await sql.unsafe(readFileSync("/test-input/mcp-lab/leaf-pin.sql", "utf8"));
  const [{ id: user }] = await sql`SELECT id FROM auth.users WHERE username = 'lab'`;
  const cookie = await createSession(user);
  const second = await createSession(user);
  const app = spawn(process.execPath, ["dist/server.js"], { stdio: "ignore", env: { ...process.env,
    SORACK_SUMMARY_API_ENABLED: "true", SORACK_SUMMARY_HOST: "summary.example.com",
    SORACK_SUMMARY_TRUSTED_PROXY_IP: "127.0.0.1" } });
  children.push(app);
  const origin = "http://127.0.0.1:3001";
  await waitFor(async () => (await fetch(origin + "/api/health").catch(() => null))?.ok);
  async function admin(path, data) {
    const response = await fetch(origin + "/api/summary-keys/" + path, { method: "POST",
      headers: { cookie: "sorack_session=" + cookie, origin, "x-dorack-ui": "summary-keys",
        "content-type": "application/json" }, body: JSON.stringify(data) });
    assert.equal(response.status, 200, path);
    return response.json();
  }
  const stop = () => admin("pause", { confirm: true });
  const recover04 = async () => {
    const { until, proof } = await admin("resume-preview", {});
    return admin("resume", { until, proof, confirm: true });
  };
  const review = g => previewMcpResume(cookie, g.id);
  const resume = (g, plan) => resumeMcpConnection(cookie, g.id, plan);
  const one = await node(), two = await node(), third = await node();
  const a = await connection(user, [one,two]), b = await connection(user, [third]);
  const legacy = await connection(user, [one], null);
  await assert.rejects(connection(user, [one], "invalid"), { code: "23514" });
  for (const g of [legacy, a]) {
    // A pre-fix session has a valid HMAC for a leaf never approved for g.
    const old = await session({ ...g, leafHash: randomHash() });
    await status(read(old), 403);
    assert.equal((await state(g)).used, 0);
    assert.equal((await state(g)).last_used_at, null);
    await assert.rejects(sql`UPDATE auth.mcp_connections SET leaf_hash = ${old.leafHash}
      WHERE id = ${g.id}`, { code: "P0001" });
  }
  console.log("ok: immutable certificate, no legacy enrollment or pre-fix session reads");
  const first = await session(a), other = await session(b);
  assert.deepEqual((await status(read(first), 200)).summary,
    { ok: 0, warn: 0, err: 0, unknown: 0, unmonitored: 2, maintenance: 0 });
  assert.equal((await status(read(other), 200)).summary.unmonitored, 1);
  for (const token of [cookie, "dorack_summary_" + randomHash(), "dorack_" + randomHash(), other.token]) {
    await status(read({ ...first, token }), 403);
  }
  await status(read(await session(a, true)), 403);
  await status(mcpSummary({ ...first, isOpen: () => false }), 503);
  assert.equal((await state(a)).used, 1);
  assert.equal((await fetch(origin + "/api/inventory", {
    headers: { authorization: "Bearer " + first.token } })).status, 401);
  console.log("ok: MCP peer, session, fixed UID counts, 04 off, no general API access");

  const replicas = [reader(), reader()];
  const q = await connection(user, [one]);
  const clients = [await session(q), await session(q)];
  const burst = await Promise.all(Array.from({ length: 12 }, (_, i) => replicas[i%2](clients[i%2])));
  assert.deepEqual(burst.map(r => r.status).sort(), [...Array(6).fill(200), ...Array(6).fill(429)]);
  assert.equal((await state(q)).used, 6);
  await status(replicas[1](other), 200);
  await sql`UPDATE auth.mcp_connections SET attempt_times = ARRAY[0::bigint] WHERE id = ${q.id}`;
  await status(read(clients[0]), 200);
  assert.equal((await state(q)).used, 1);
  console.log("ok: 6/12 across two independent processes and sessions, separate connection, rolling quota");

  const before = await generation();
  const initialA = await state(a), initialB = await state(b);
  const resumes = async g => sql`SELECT actor_id, revision FROM auth.mcp_actions
    WHERE connection_id=${g.id} AND action='resume'`;
  await stop();
  await status(read(first), 403);
  await status(read(other), 403);
  assert.equal(await review(legacy), null);
  const stale = await review(a);
  await stop();
  assert.equal(await generation(), before + 2);
  assert.equal(await resume(a, stale), false);
  const plan = await review(a);
  assert.equal(plan.count, 2);
  assert.equal(await resumeMcpConnection(second, a.id, plan), false);
  assert.equal(await resume(b, plan), false);
  assert.equal(await resume(a, { ...plan, until: Date.now() - 5 }), false);
  assert.equal((await resumes(a)).length, 0);
  assert.deepEqual((await Promise.all([resume(a, plan), resume(a, plan)])).sort(), [false, true]);
  const actions = await resumes(a);
  assert.equal(actions.length, 1);
  assert.equal(actions[0].actor_id, user);
  assert.equal(actions[0].revision, initialA.revision + 1);
  assert.equal((await state(a)).revision, initialA.revision + 1);
  assert.equal((await state(a)).approved_generation, before + 2);
  assert.equal((await resumes(b)).length, 0);
  assert.deepEqual(await state(b), initialB);
  await status(read(first), 403);
  await status(read(other), 403);
  await status(issueMcpSession({ peerHash:b.peerHash, leafHash:b.leafHash,
    expiresAtMs:Date.now()+300_000, isOpen:()=>true }), 403);
  console.log("ok: one resume action and revision for A, neither old session nor fresh B issuance allowed");
  const renewed = await session(a);
  await status(read(renewed), 200);
  assert.equal((await sql`SELECT paused FROM auth.summary_control`)[0].paused, true);
  await recover04();
  await status(read(renewed), 200);
  await status(read(other), 403);
  await stop();
  await recover04();
  await status(read(renewed), 403);
  await status(read(other), 403);
  assert(await resume(b, await review(b)));
  const fresh = await session(b);
  await status(read(fresh), 200);
  assert(await stopMcpConnection(cookie, b.id, "pause"));
  const pausedPlan = await review(b);
  assert(await stopMcpConnection(cookie, b.id, "pause"));
  assert.equal(await resume(b, pausedPlan), false);
  const canceled = await previewMcpResume(second, b.id);
  await destroySession(second);
  assert.equal(await resumeMcpConnection(second, b.id, canceled), false);
  assert(await resume(b, await review(b)));
  await status(read(fresh), 403);
  await status(read(await session(b)), 200);
  console.log("ok: repeated global stop, independent resumes in both orders, concurrent and stale approvals");

  // Hold a target until the reservation has committed and aggregation is
  // waiting. A stop/revocation must not need the inventory lock.
  for (const action of ["stop", "revoke", "session"]) {
    const g = await connection(user, [one]), p = await session(g);
    let pending;
    await sql.begin(async tx => {
      await tx`SELECT id FROM inventory.nodes WHERE uid = ${one.uid} FOR UPDATE`;
      pending = replicas[0](p);
      await waitFor(async () => (await state(g)).used === 1);
      if (action === "stop") await stop();
      if (action === "revoke") assert(await stopMcpConnection(cookie, g.id, "revoke"));
      if (action === "session") await sql`DELETE FROM auth.mcp_sessions WHERE token_hash = ${mcpSessionDigest(p.leafHash, p.token)}`;
    });
    await status(pending, 403);
    assert.equal((await state(g)).last_used_at, null);
    if (action === "revoke") assert.equal(await review(g), null);
    if (action === "stop") {
      assert(await resume(g, await review(g)));
      await status(replicas[1](p), 403);
      await recover04();
    }
  }
  console.log("ok: stop, revoke and session loss during an inventory lock wait");

  // Hold the success audit until after the stop. Check the stop commits
  // before releasing the lock, even though the reader is still in flight.
  const held = await connection(user, [one]), heldSession = await session(held);
  let waiting, stopping;
  await sql.begin(async tx => {
    await tx`LOCK TABLE auth.mcp_reads IN ACCESS EXCLUSIVE MODE`;
    waiting = replicas[0](heldSession);
    await waitFor(async () => (await sql`SELECT 1 FROM pg_stat_activity
      WHERE wait_event_type = 'Lock' AND query ILIKE '%mcp_reads%'`).length > 0);
    const prev = await generation();
    stopping = stop();
    await waitFor(async () => await generation() === prev + 1);
  });
  await stopping;
  await status(waiting, 403);
  assert.equal((await state(held)).last_used_at, null);
  assert.equal((await sql`SELECT * FROM auth.mcp_reads WHERE connection_id = ${held.id} AND reason = 'ok'`).length, 0);
  await recover04();
  console.log("ok: global stop during blocked audit, no successful read or last-used time");

  const target = await node(), g = await connection(user, [target,two]), p = await session(g);
  await sql`UPDATE inventory.nodes SET id = ${randomUUID()}, uid = uid WHERE uid = ${target.uid}`;
  await status(read(p), 200);
  await sql`UPDATE inventory.nodes SET archived_at = now() WHERE uid = ${target.uid}`;
  await status(read(p), 403);
  await sql`UPDATE inventory.nodes SET archived_at = null WHERE uid = ${target.uid}`;
  assert((await state(g)).suspended_at);
  assert.equal(await review(g), null);
  await status(read(p), 403);
  const replacement = await node(), linked = await connection(user, [replacement]);
  await sql`DELETE FROM inventory.nodes WHERE uid = ${replacement.uid}`;
  await node(replacement.id);
  assert((await state(linked)).suspended_at);
  const [issuer] = await sql`INSERT INTO auth.users (username, password_hash)
    VALUES (${randomUUID()}, 'unused') RETURNING id`;
  const orphan = await connection(issuer.id, [two]);
  await sql`DELETE FROM auth.users WHERE id = ${issuer.id}`;
  assert((await state(orphan)).suspended_at);
  await status(read(await session(orphan)), 403);
  const duplicate = await connection(user, [two,two]);
  await status(read(await session(duplicate)), 403);
  console.log("ok: rename, archive, restore, purge, display ID reuse, lost issuer and duplicate UID rejection");

  // A policy bump or expired registration is denied even with a current
  // session. Refuse attempts to shrink an existing grant in place.
  for (const expired of [true, false]) {
    const [invalid] = await sql`INSERT INTO auth.mcp_connections
      (issuer_id, peer_hash, leaf_hash, scope, policy_version, node_uids, issued_at, expires_at, approved_generation)
      VALUES (${user}, ${randomHash()}, ${randomHash()}, 'status.summary.read', ${expired ? 1 : 2}, ${[one.uid]},
        now() - interval '2 hours', now() + ${expired ? -1 : 1} * interval '1 hour', ${await generation()})
      RETURNING id, peer_hash AS "peerHash", leaf_hash AS "leafHash"`;
    await status(read(await session(invalid)), 403);
    assert.equal(await review(invalid), null);
    assert.equal((await state(invalid)).used, 0);
  }
  await assert.rejects(sql`UPDATE auth.mcp_connections SET node_uids = ${[one.uid]} WHERE id = ${a.id}`,
    e => e.code === "P0001");
  const heldGrant = await connection(user, [two]), late = await session(heldGrant);
  let delayed;
  await sql.begin(async tx => {
    await tx`SELECT uid FROM inventory.nodes WHERE uid = ${two.uid} FOR UPDATE`;
    delayed = replicas[1](late);
    await waitFor(async () => (await state(heldGrant)).used === 1);
    await sql`UPDATE auth.mcp_sessions SET expires_at = clock_timestamp() - interval '1 second'
      WHERE token_hash = ${mcpSessionDigest(late.leafHash, late.token)}`;
  });
  await status(delayed, 403);
  assert.equal((await state(heldGrant)).last_used_at, null);
  console.log("ok: unsupported policy, expired registration, fixed targets and in-flight session expiry");

  const fault = await connection(user, [two]), credentials = await session(fault);
  await sql`ALTER TABLE auth.mcp_reads ADD CONSTRAINT lab_audit_failure CHECK (reason <> 'ok') NOT VALID`;
  try {
    await status(read(credentials), 503);
    assert.equal((await state(fault)).last_used_at, null);
    assert.equal((await state(fault)).used, 1);
  } finally {
    await sql`ALTER TABLE auth.mcp_reads DROP CONSTRAINT lab_audit_failure`;
  }
  await sql`ALTER TABLE auth.summary_control RENAME TO summary_control_unavailable`;
  try { await status(read(credentials), 503); }
  finally { await sql`ALTER TABLE auth.summary_control_unavailable RENAME TO summary_control`; }
  await status(read(credentials), 200);
  const ok = await sql`SELECT * FROM auth.mcp_reads WHERE connection_id = ${fault.id} AND reason = 'ok'`;
  assert.equal(ok.length, 1);
  const audit = JSON.stringify([await sql`SELECT * FROM auth.mcp_reads`, await sql`SELECT * FROM auth.mcp_actions`]);
  for (const marker of [cookie, p.token, credentials.token, credentials.peerHash, two.uid, "lab-only-name",
    "unmonitored", plan.proof]) assert(!audit.includes(marker), "sensitive audit field");
  await sql`UPDATE auth.mcp_reads SET occurred_at = now() - interval '31 days' WHERE request_id = ${ok[0].request_id}`;
  await pruneMcpHistory();
  assert.equal((await sql`SELECT * FROM auth.mcp_reads WHERE request_id = ${ok[0].request_id}`).length, 0);
  assert((await sql`SELECT * FROM auth.mcp_reads WHERE reason = 'ok'`).length > 0);
  assert.equal((await sql`SELECT * FROM auth.mcp_sessions WHERE expires_at < now()`).length, 0);
  console.log("ok: audit rollback, unavailable control, redaction, read and session retention");
}
let code = 0;
try { await tests(); }
catch (err) {
  // Avoid SQL parameters and credential values in failure output.
  console.error(err.name, err.code, err.cause?.code, err.constraint_name,
    err.stack?.split("\n").filter(line => line.includes("at ") && line.includes("[eval")).slice(0, 5));
  code = 1;
} finally {
  for (const c of children) c.kill();
  await sql.end({ timeout: 2 });
}
process.exit(code);
