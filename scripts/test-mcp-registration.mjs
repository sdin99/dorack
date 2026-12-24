// Only via scripts/mcp-lab/permissions.ps1 -RegistrationOnly. Fresh DB, no listener.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { fork } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import postgres from "postgres";
import { runMigrations } from "./dist/db/migrate.js";
import { createSession, destroySession } from "./dist/lib/session.js";
import { issueMcpSession } from "./dist/lib/mcp-session.js";
import { mcpSummary } from "./dist/lib/mcp-reads.js";
import { previewMcpResume, resumeMcpConnection } from "./dist/lib/mcp-control.js";
import {
  request, claim, preview, approve, inspect, previewUnlock, unlock, mockReauth,
  prepareIssue, mockSign, collect, activate,
} from "./registration.mjs";

const consent = { scope: true, single: true, overlap: true };
const random = () => randomBytes(32).toString("hex");
const day = 86_400_000;
const sql = postgres({ host: "postgres", database: "summary_c1_test",
  username: process.env.POSTGRES_USERNAME, password: process.env.POSTGRES_PASSWORD, onnotice() {} });
const children = [];
const expect = async (p, result) => assert.equal(await p, result);
const deny = p => expect(p, "denied");
const stepUp = (cookie, v) => mockReauth(cookie, "register", v.proof);
const accept = (cookie, v, flags = consent) => approve(cookie, v.proof, stepUp(cookie, v), flags);
let phase = "setup", user, cookie, install;
function mark(name) { phase = name; console.log("test:", name); }

async function node() {
  const [n] = await sql`INSERT INTO inventory.nodes(id,name,type)
    VALUES (${randomUUID()},'registration-sample','vm') RETURNING uid`;
  return n.uid;
}
async function open() {
  const proof = await previewUnlock(cookie);
  assert.equal(proof.length, 64);
  const auth = mockReauth(cookie, "unlock", proof);
  await expect(unlock(cookie, proof, auth), "opened");
  await deny(unlock(cookie, proof, auth));
}
async function stop() {
  // Same write as the 04 admin route. A repeated stop must invalidate pending unlocks.
  await sql`UPDATE auth.summary_control SET paused = true, stopped_by = ${user},
    stopped_at = clock_timestamp(), revision = revision + 1 WHERE id = 1`;
}
async function pending(owner = cookie) {
  const peer = random();
  const r = await request(install, peer);
  assert(r.id);
  await expect(claim(owner, r.id, r.code), "claimed");
  return { ...r, peer, installation: install };
}
async function ready(owner = cookie, ids) {
  const r = await pending(owner);
  ids ??= [await node()];
  const v = await preview(owner, r.id, ids, Date.now() + 7 * day);
  assert(v.proof);
  return { ...r, v };
}
async function signed(owner = cookie) {
  const r = await ready(owner);
  await expect(accept(owner, r.v), "approved");
  const leaf = await mockSign(await prepareIssue(r.id));
  assert.equal(leaf.length, 64);
  await expect(collect(r.id), "issued");
  return { ...r, leaf };
}
const peer = r => ({ peerHash: r.peer, leafHash: r.leaf ?? random(),
  expiresAtMs: Date.now() + day, isOpen: () => true });
async function blocked(r) {
  assert.equal((await issueMcpSession(peer(r))).status, 403);
  const [{ n }] = await sql`SELECT count(*)::int AS n FROM auth.mcp_connections WHERE peer_hash = ${r.peer}`;
  assert.equal(n, 0);
}

async function totals(id) {
  const [row] = await sql`SELECT
    (SELECT count(*)::int FROM enrollment.requests WHERE id = ${id} AND consumed IS NOT NULL) AS consumed,
    (SELECT count(*)::int FROM enrollment.reviews WHERE request_id = ${id} AND used IS NOT NULL) AS proofs,
    (SELECT count(*)::int FROM enrollment.jobs WHERE request_id = ${id}) AS jobs,
    (SELECT count(*)::int FROM enrollment.audit WHERE subject = ${id} AND event = 'approved') AS approvals,
    (SELECT count(*)::int FROM enrollment.audit WHERE subject = ${id} AND event = 'activated') AS activations`;
  return Object.values(row);
}

async function replica() {
  const child = fork(new URL(import.meta.url), ["worker"], { stdio: ["ignore","ignore","inherit","ipc"] });
  children.push(child);
  await once(child, "message", { signal: AbortSignal.timeout(10000) });
  return v => {
    const response = once(child, "message", { signal: AbortSignal.timeout(12000) });
    child.send({ cookie, v });
    return response.then(([result]) => result);
  };
}

// Hold a real DB lock and wait until the target decision is parked. Sleeps
// alone cannot establish the ordering of stop vs approval vs activation.
async function during(lock, work, change, expected) {
  let result;
  await sql.begin(async tx => {
    await tx.unsafe(lock);
    const [{ pid }] = await tx`SELECT pg_backend_pid() AS pid`;
    result = work();
    for (let i = 0; i < 300; i++) {
      const [waiter] = await sql`SELECT 1 FROM pg_stat_activity
        WHERE ${pid} = ANY(pg_blocking_pids(pid))`;
      if (waiter) {
        await change();
        return;
      }
      await delay(10);
    }
    throw Error("Barrier not reached");
  });
  await expect(result, expected);
}

async function tests() {
  assert.equal(process.argv.length, 2);
  const [empty] = await sql`SELECT to_regnamespace('auth') IS NULL AS fresh`;
  assert(empty.fresh);
  await runMigrations();
  await sql.unsafe(readFileSync("/test-input/mcp-lab/leaf-pin.sql", "utf8"));
  await sql.unsafe(readFileSync("/test-input/mcp-lab/registration.sql", "utf8"));
  [{ id: user }] = await sql`INSERT INTO auth.users(username,password_hash)
    VALUES ('registration-lab',${random()}) RETURNING id`;
  [{ installation: install }] = await sql`SELECT installation FROM auth.summary_control`;
  cookie = await createSession(user);
  const other = await createSession(user);
  const first = await node(), second = await node();

  mark("R1 closed by default, explicit unlock, installation, code budget and one claim");
  await deny(request(install, random()));
  const gate = await previewUnlock(cookie);
  await deny(unlock(other, gate, mockReauth(other, "unlock", gate)));
  await deny(unlock(cookie, gate, mockReauth(cookie, "register", gate)));
  await open();
  await deny(request(randomUUID(), random()));
  const bad = await request(install, random());
  for (let i = 0; i < 5; ++i) await deny(claim(cookie, bad.id, "invalid"));
  await deny(claim(cookie, bad.id, bad.code));
  const a = await pending();
  await deny(request(install, a.peer));
  await deny(claim(cookie, a.id, a.code));
  await deny(claim(other, a.id, a.code));
  await deny(preview(other, a.id, [first], Date.now() + day));
  await blocked(a);

  mark("R2 fixed UID, lifetime, admin and independent single-node consent");
  for (const ids of [[],[first,first],[randomUUID()],["vm"]]) {
    await deny(preview(cookie, a.id, ids, Date.now() + day));
  }
  for (const exp of [Date.now()-1,Date.now()+31*day]) await deny(preview(cookie, a.id, [first], exp));
  const view = await preview(cookie, a.id, [first], Date.now()+30*day);
  assert(view.single && view.summary.unmonitored === 1);
  await deny(accept(other, view));
  await deny(approve(cookie, view.proof, random(), consent));
  await deny(approve(cookie, view.proof, mockReauth(cookie, "unlock", view.proof), consent));
  await deny(accept(cookie, view, { scope: true }));
  await deny(accept(cookie, view, { single: true }));
  await deny(approve(cookie, a.code, stepUp(cookie, view), consent));
  assert.deepEqual(await totals(a.id), [0,0,0,0,0]);

  mark("R3 independent processes, two previews of one request, lost approval result");
  const workers = [await replica(), await replica()];
  const b = await preview(cookie, a.id, [second,first], Date.now() + day);
  assert.deepEqual(b.ids, [first,second].sort());
  let race;
  await sql.begin(async tx => {
    const [{ pid }] = await tx`SELECT pg_backend_pid() AS pid FROM enrollment.requests WHERE id = ${a.id} FOR UPDATE`;
    race = Promise.all([workers[0](view),workers[1](b)]);
    for (let i = 0; i < 300; ++i) {
      const [{ n }] = await sql`SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE wait_event_type = 'Lock' AND query LIKE '%enrollment.requests%'
          AND pid <> ${pid}`;
      if (n === 2) return;
      await delay(10);
    }
    throw Error("Both processes did not reach the lock");
  });
  const outcomes = await race;
  const winner = outcomes[0] === "approved" ? view : b;
  assert.deepEqual(outcomes.sort(), ["approved","denied"]);
  await expect(inspect(cookie, a.id), "approved");
  await deny(inspect(other, a.id));
  await deny(accept(cookie, winner));
  assert.deepEqual(await totals(a.id), [1,1,1,1,0]);
  await blocked(a);

  const duplicate = await ready();
  const same = await Promise.all(workers.map(worker => worker(duplicate.v)));
  assert.deepEqual(same.sort(), ["approved","denied"]);
  assert.deepEqual(await totals(duplicate.id), [1,1,1,1,0]);
  await blocked(duplicate);

  mark("R4 mock issuer retry, wrong device, concurrent completion, existing session reader");
  const ticket = await prepareIssue(a.id);
  await deny(collect(a.id));
  const leaf = await mockSign(ticket);
  assert.equal(await mockSign(ticket), leaf);
  await deny(mockSign({ ...ticket, binding: random() }));
  await expect(collect(a.id), "issued");
  const device = { ...a, leaf };
  for (const wrong of [{ peer:random() },{ leaf:random() },{ installation:randomUUID() }]) {
    await deny(activate(a.id, { ...device, ...wrong }));
  }
  await blocked(device);
  assert.deepEqual((await Promise.all([activate(a.id, device),activate(a.id, device)])).sort(),
    ["activated","denied"]);
  assert.deepEqual(await totals(a.id), [1,1,1,1,1]);
  await expect(inspect(cookie, a.id), "completed");
  assert.equal((await issueMcpSession({ ...peer(device), leafHash: random() })).status, 403);
  const session = await issueMcpSession(peer(device));
  assert.equal(session.status, 200);
  assert.equal(session.session.count, winner.ids.length);
  const read = () => mcpSummary({ ...peer(device), token: session.session.token });
  assert.equal((await read()).summary.unmonitored, winner.ids.length);
  const [grant] = await sql`SELECT id, leaf_hash FROM auth.mcp_connections WHERE peer_hash = ${a.peer}`;
  assert.equal(grant.leaf_hash, leaf);

  mark("R4a issuer ledger must still match the collected certificate and approved scope");
  for (const field of ["leaf", "binding"]) {
    const drift = await signed();
    await sql`UPDATE enrollment.issued SET ${sql(field)} = ${random()} WHERE request_id = ${drift.id}`;
    await deny(activate(drift.id, drift));
    await blocked(drift);
  }

  mark("R5 overlap, fresh counts, changed grant sets and archived/restored UID");
  const overlap = await ready(cookie, [first]);
  assert.equal(overlap.v.mcp, 1);
  await deny(accept(cookie, overlap.v, { single:true, scope:true }));
  async function addKey(uid) {
    await sql`INSERT INTO auth.summary_keys(issuer_id,name,scope,policy_version,node_uids,
      preview_until,key_hash,issued_at,expires_at)
      VALUES (${user},'sample','status.summary.read',1,${[uid]},now(),${random()},now(),now()+interval '1 day')`;
  }
  await addKey(first);
  const refreshed = await preview(cookie, overlap.id, [first], overlap.v.expires);
  assert.equal(refreshed.keys, 1);
  assert.equal(refreshed.mcp, 1);
  await deny(accept(cookie, overlap.v));
  await deny(accept(cookie, refreshed, { scope:true, single:true }));
  await expect(accept(cookie, refreshed), "approved");
  const stale = await ready();
  const target = stale.v.ids[0];
  await sql`UPDATE inventory.nodes SET meta = '{"maintenance":true}'::jsonb WHERE uid = ${target}`;
  await deny(accept(cookie, stale.v));
  await sql`UPDATE inventory.nodes SET meta = '{}'::jsonb WHERE uid = ${target}`;
  await deny(accept(cookie, stale.v));
  const again = await preview(cookie, stale.id, [target], stale.v.expires);
  await sql`UPDATE inventory.nodes SET archived_at = now() WHERE uid = ${target}`;
  await sql`UPDATE inventory.nodes SET archived_at = NULL WHERE uid = ${target}`;
  await deny(accept(cookie, again));
  const archived = await signed();
  await sql`UPDATE inventory.nodes SET archived_at = now() WHERE uid = ${archived.v.ids[0]}`;
  await deny(activate(archived.id, archived));
  await blocked(archived);
  const changed = await signed();
  await addKey(changed.v.ids[0]);
  await deny(activate(changed.id, changed));
  await blocked(changed);

  mark("R6 expiry, replaced peer, lost session and deleted issuer");
  const expired = await ready();
  await sql`UPDATE enrollment.requests SET deadline = clock_timestamp() WHERE id = ${expired.id}`;
  await deny(accept(cookie, expired.v));
  const late = await ready();
  await sql`UPDATE enrollment.reviews SET deadline = clock_timestamp() + interval '2 seconds'
    WHERE request_id = ${late.id}`;
  await during("LOCK TABLE enrollment.audit IN ACCESS EXCLUSIVE MODE", () => accept(cookie, late.v),
    () => sql`SELECT pg_sleep_until(deadline) FROM enrollment.reviews WHERE request_id = ${late.id}`, "denied");
  assert.deepEqual(await totals(late.id), [0,0,0,0,0]);
  const timedOut = await signed();
  await sql`UPDATE enrollment.requests SET deadline = clock_timestamp() WHERE id = ${timedOut.id}`;
  await deny(activate(timedOut.id, timedOut));
  const changedPeer = await ready();
  await sql`UPDATE enrollment.requests SET peer = ${random()} WHERE id = ${changedPeer.id}`;
  await deny(accept(cookie, changedPeer.v));
  const loggedOut = await ready(other);
  const abandoned = await signed(other);
  await destroySession(other);
  await deny(accept(other, loggedOut.v));
  await deny(activate(abandoned.id, abandoned));
  const [gone] = await sql`INSERT INTO auth.users(username,password_hash)
    VALUES ('former-admin',${random()}) RETURNING id`;
  const orphan = await signed(await createSession(gone.id));
  await sql`DELETE FROM auth.users WHERE id = ${gone.id}`;
  await deny(activate(orphan.id, orphan));
  for (const r of [expired,late,timedOut,changedPeer,loggedOut,abandoned,orphan]) await blocked(r);

  mark("R7 approval and activation audit failures roll back all changes");
  const fault = await ready();
  const finalFault = await signed();
  await sql`ALTER TABLE enrollment.audit ADD CONSTRAINT lab_fail CHECK (false) NOT VALID`;
  try {
    await expect(accept(cookie, fault.v), "unknown");
    await expect(activate(finalFault.id, finalFault), "unknown");
  } finally { await sql`ALTER TABLE enrollment.audit DROP CONSTRAINT lab_fail`; }
  assert.deepEqual(await totals(fault.id), [0,0,0,0,0]);
  assert.deepEqual(await totals(finalFault.id), [1,1,1,1,0]);
  await expect(inspect(cookie, fault.id), "pending");
  await expect(inspect(cookie, finalFault.id), "issued");
  await blocked(finalFault);

  mark("R8 concurrent key creation, stop during audit, old grants and sessions");
  const concurrent = await ready();
  await sql.begin(async tx => {
    const [{ pid }] = await tx`SELECT pg_backend_pid() AS pid`;
    await tx`INSERT INTO auth.summary_keys(issuer_id,name,scope,policy_version,node_uids,
      preview_until,key_hash,issued_at,expires_at)
      VALUES (${user},'concurrent','status.summary.read',1,${concurrent.v.ids},now(),${random()},now(),now()+interval '1 day')`;
    race = accept(cookie, concurrent.v);
    for (let i = 0; i < 300; ++i) {
      if ((await sql`SELECT 1 FROM pg_stat_activity WHERE ${pid} = ANY(pg_blocking_pids(pid))`).length) return;
      await delay(10);
    }
    throw Error("Overlap barrier not reached");
  });
  await deny(race);
  const beforeStop = await ready();
  const inFlight = await ready();
  await expect(accept(cookie, inFlight.v), "approved");
  const oldTicket = await prepareIssue(inFlight.id);
  const parked = await ready();
  const auditLock = "LOCK TABLE enrollment.audit IN ACCESS EXCLUSIVE MODE";
  await during(auditLock, () => accept(cookie, parked.v), stop, "denied");
  assert.deepEqual(await totals(parked.id), [0,0,0,0,0]);
  await deny(accept(cookie, beforeStop.v));
  await deny(request(install, random()));
  await deny(prepareIssue(inFlight.id));
  assert.equal((await mockSign(oldTicket)).length, 64);
  await deny(collect(inFlight.id));
  await expect(inspect(cookie, inFlight.id), "invalid");
  assert.equal((await read()).status, 403);
  assert.equal((await issueMcpSession(peer(device))).status, 403);
  const staleUnlock = await previewUnlock(cookie);
  await stop();
  await deny(unlock(cookie, staleUnlock, mockReauth(cookie, "unlock", staleUnlock)));
  await sql`UPDATE auth.summary_control SET paused = false, revision = revision + 1 WHERE id = 1`;
  await deny(request(install, random()));
  assert.equal((await issueMcpSession(peer(device))).status, 403);

  mark("R9 unlock does not restore old requests, 04 reads, grants or sessions");
  await stop();
  await open();
  const [control] = await sql`SELECT paused,registration_locked FROM auth.summary_control`;
  assert(control.paused && !control.registration_locked);
  await deny(accept(cookie, beforeStop.v));
  await deny(collect(inFlight.id));
  await blocked(inFlight);
  assert.equal((await issueMcpSession(peer(device))).status, 403);
  const fresh = await signed();
  await during(auditLock, () => activate(fresh.id, fresh), stop, "denied");
  assert.deepEqual(await totals(fresh.id), [1,1,1,1,0]);
  await blocked(fresh);
  const plan = await previewMcpResume(cookie, grant.id);
  assert(await resumeMcpConnection(cookie, grant.id, plan));
  await deny(request(install, random()));
  assert.equal((await read()).status, 403);
  assert.equal((await issueMcpSession(peer(device))).status, 200);
  await open();
  await deny(activate(fresh.id, fresh));
  const newDevice = await signed();
  await sql`UPDATE inventory.nodes SET meta = '{"maintenance":true}'::jsonb
    WHERE uid = ${newDevice.v.ids[0]}`;
  await expect(activate(newDevice.id, newDevice), "activated");
  const newSession = await issueMcpSession(peer(newDevice));
  assert.equal(newSession.status, 200);
  assert.equal((await mcpSummary({ ...peer(newDevice), token: newSession.session.token })).summary.maintenance, 1);

  mark("R10 missing control, redacted records and secret storage");
  const missing = await ready();
  await sql`ALTER TABLE auth.summary_control RENAME TO control_unavailable`;
  try {
    await expect(accept(cookie, missing.v), "unknown");
    await expect(request(install, random()), "unknown");
  } finally { await sql`ALTER TABLE auth.control_unavailable RENAME TO summary_control`; }
  assert.deepEqual(await totals(missing.id), [0,0,0,0,0]);
  const audit = JSON.stringify(await sql`SELECT * FROM enrollment.audit`);
  const records = JSON.stringify([await sql`SELECT * FROM enrollment.requests`,
    await sql`SELECT * FROM enrollment.reviews`,await sql`SELECT * FROM enrollment.jobs`,audit]);
  for (const marker of [cookie, other, a.code, view.proof, b.proof, stepUp(cookie, winner), session.session.token]) {
    assert(!records.includes(marker), "unexpected plaintext");
  }
  for (const marker of [a.peer, first, second, leaf, "unmonitored", "registration-sample"]) {
    assert(!audit.includes(marker), "unexpected audit field");
  }

}

if (process.argv[2] === "worker") {
  process.on("message", async ({ cookie, v }) => process.send(await accept(cookie, v)));
  process.send("ready");
} else {
  let code = 0;
  try { await tests(); console.log("ok: registration lab"); }
  catch (err) {
    console.error(phase, err.name, err.code, err.cause?.code, err.constraint_name,
      err.stack?.split("\n").filter(l => l.startsWith("    at ") && l.includes("test-mcp-registration.mjs")).slice(0,4));
    code = 1;
  } finally {
    for (const c of children) c.kill();
    await sql.end({ timeout: 2 });
  }
  process.exit(code);
}
