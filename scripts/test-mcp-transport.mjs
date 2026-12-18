// Test-only TLS clients and child processes. The test runner provides
// temporary leaf credentials over stdin. No CA signing key is present.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHash, randomBytes, randomUUID, X509Certificate } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { request } from "node:https";
import { setTimeout as delay } from "node:timers/promises";
import postgres from "postgres";

assert.equal(process.env.SUMMARY_TEST, "disposable");
assert.equal(process.env.POSTGRES_HOST, "postgres");
assert.equal(process.env.POSTGRES_DB, "summary_c1_test");
assert.equal(process.env.SORACK_SUMMARY_API_ENABLED, "false");
process.env.SORACK_AUTH_SECRET = randomBytes(32).toString("hex");
process.env.SORACK_GIT_TOKEN_KEY = randomBytes(32).toString("base64");
const { createSession } = await import("./dist/lib/session.js");
const { previewMcpResume, resumeMcpConnection, stopMcpConnection } = await import("./dist/lib/mcp-control.js");
const sql = postgres({ host: "postgres", database: "summary_c1_test", username: process.env.POSTGRES_USERNAME,
  password: process.env.POSTGRES_PASSWORD, onnotice() {} });
let input = "";
for await (const chunk of process.stdin) input += chunk;
const pki = JSON.parse(input.replace(/^\uFEFF/, ""));
input = "";
const hostname = "mcp.example.com";
const sessionPath = "/internal/mcp/v1/session";
const summaryPath = "/internal/mcp/v1/status-summary";
const children = [];
let logs = "", phase = "startup";
const record = child => {
  children.push(child);
  for (const stream of [child.stdout, child.stderr]) stream.on("data", b => { logs += b; });
};
function mark(name) {
  phase = name;
  console.log("test:", name);
}
async function waitFor(check, timeout = 8000) {
  const until = Date.now() + timeout;
  do {
    if (await check()) return;
    await delay(30);
  } while (Date.now() < until);
  throw Error("Test barrier timed out");
}
async function listener(server = pki.server, clientCa = pki.clientCa, database = process.env.POSTGRES_DB) {
  const child = spawn(process.execPath, ["--input-type=module"], { stdio: ["pipe","pipe","pipe","ipc"],
    env: { ...process.env, POSTGRES_DB: database } });
  record(child);
  child.stdin.end(`
    import { listenMcp } from "./dist/lib/mcp-transport.js";
    process.once("message", async identity => {
      const handle = await listenMcp(identity);
      process.send(handle.port);
      process.once("message", async () => {
        await handle.close();
        process.send("closed");
      });
    });
  `);
  const ready = once(child, "message", { signal: AbortSignal.timeout(8000) });
  child.send({ hostname, clientCa, ...server });
  const [port] = await ready;
  assert(Number.isInteger(port));
  return { port, async close() {
    const closed = once(child, "message", { signal: AbortSignal.timeout(8000) });
    child.send("close");
    assert.equal((await closed)[0], "closed");
  } };
}
function call(server, identity, options = {}) {
  const { token, path = token ? summaryPath : sessionPath, method = token ? "GET" : "POST",
    headers = {}, body, servername = hostname, tlsSession } = options;
  return new Promise(resolve => {
    let resumed, ticket;
    const req = request({
      hostname: "127.0.0.1", port: server.port, servername, agent: false, session: tlsSession,
      ca: pki.serverCa, ...identity, path, method,
      headers: { host: hostname + ":" + server.port, ...(token ? { authorization: "Bearer " + token } : {}), ...headers },
    }, res => {
      let data = "";
      res.on("data", b => { data += b; });
      res.on("error", () => resolve({ status: 0 }));
      res.on("end", () => resolve({ status: res.statusCode, data, headers: res.headers, resumed, ticket }));
    });
    req.on("socket", socket => {
      socket.on("secureConnect", () => { resumed = socket.isSessionReused(); });
      socket.on("session", s => { ticket = s; });
    });
    req.setTimeout(12000, () => req.destroy());
    req.on("error", () => resolve({ status: 0 }));
    req.end(body);
  });
}
async function expect(request, ...statuses) {
  const r = await request;
  assert(statuses.includes(r.status), "HTTP " + r.status);
  if (r.status) {
    assert.equal(r.headers["cache-control"], "no-store");
    assert.equal(r.headers.connection, "close");
    if (r.status !== 200) assert.equal(r.data, '{"error":"unavailable"}');
  }
  return r;
}
async function issue(server, client, count = 1) {
  const r = await expect(call(server, client), 200);
  const session = JSON.parse(r.data);
  assert.deepEqual(Object.keys(session).sort(), ["count","expiresInMs","generation","revision","token"]);
  assert.equal(session.count, count);
  assert(session.expiresInMs > 0 && session.expiresInMs <= 300000);
  assert(/^dorack_mcp_[A-Za-z0-9_-]{43}$/.test(session.token));
  assert.equal(r.resumed, false);
  return session;
}
async function read(server, client, token, ...statuses) {
  return expect(call(server, client, { token }), ...statuses);
}
const generation = async (db = sql) => (await db`SELECT stop_generation AS n FROM auth.summary_control`)[0].n;
function fingerprints(client) {
  const x = new X509Certificate(client.cert);
  const hash = der => createHash("sha256").update(der).digest("hex");
  return { peerHash: hash(x.publicKey.export({ type: "spki", format: "der" })), leafHash: hash(x.raw) };
}
async function grant(user, client, seconds = 3600, n = 1, db = sql, pinned = true) {
  const { peerHash, leafHash } = fingerprints(client);
  const uids = Array.from({ length: n }, () => randomUUID());
  for (const uid of uids) await db`INSERT INTO inventory.nodes(id, uid, name, type)
    VALUES (${randomUUID()}, ${uid}, 'transport-marker', 'vm')`;
  const [g] = await db`INSERT INTO auth.mcp_connections
    (issuer_id, peer_hash, leaf_hash, scope, policy_version, node_uids, issued_at, expires_at, approved_generation)
    VALUES (${user}, ${peerHash}, ${pinned ? leafHash : null}, 'status.summary.read', 1, ${uids}, now() - interval '1 hour',
      now() + ${seconds} * interval '1 second', ${await generation(db)}) RETURNING id`;
  return { ...g, peerHash, leafHash, uids };
}
const sessions = g => sql`SELECT * FROM auth.mcp_sessions WHERE connection_id = ${g.id}`;
const used = async g => (await sql`SELECT cardinality(attempt_times) AS n FROM auth.mcp_connections
  WHERE id = ${g.id}`)[0].n;
const successes = async g => (await sql`SELECT count(*)::int AS n FROM auth.mcp_reads
  WHERE connection_id = ${g.id} AND reason = 'ok'`)[0].n;

// Give the other certificate its own approval in an independent database.
// A rejection in the original database must not be a TLS fixture failure.
async function reverseControl() {
  const database = "mcp_pin_control";
  await sql`CREATE DATABASE mcp_pin_control`;
  const migration = spawn(process.execPath, ["dist/db/migrate.js"], {
    stdio: "ignore", env: { ...process.env, POSTGRES_DB: database } });
  assert.equal((await once(migration, "exit"))[0], 0);
  const db = postgres({ host: "postgres", database, username: process.env.POSTGRES_USERNAME,
    password: process.env.POSTGRES_PASSWORD, onnotice() {} });
  try {
    await db.unsafe(readFileSync("/test-input/mcp-lab/leaf-pin.sql", "utf8"));
    const [user] = await db`INSERT INTO auth.users(username,password_hash)
      VALUES ('pin-control',${randomBytes(32).toString("hex")}) RETURNING id`;
    await grant(user.id, pki.sameKey, 3600, 1, db);
    const server = await listener(pki.server, pki.clientCa, database);
    try {
      const second = await issue(server, pki.sameKey);
      await read(server, pki.sameKey, second.token, 200);
      await expect(call(server, pki.a), 403);
      await read(server, pki.a, second.token, 403);
    } finally { await server.close(); }
  } finally { await db.end(); }
}

async function tests() {
  const [{ id: user }] = await sql`SELECT id FROM auth.users WHERE username = 'lab'`;
  const cookie = await createSession(user);
  const origin = "http://127.0.0.1:3001";
  async function admin(path, data) {
    const res = await fetch(origin + "/api/summary-keys/" + path, { method: "POST",
      headers: { cookie: "sorack_session=" + cookie, origin, "x-dorack-ui": "summary-keys",
        "content-type": "application/json" }, body: JSON.stringify(data) });
    assert.equal(res.status, 200);
    return res.json();
  }
  const pause = () => admin("pause", { confirm: true });
  const approve = async g => assert(await resumeMcpConnection(cookie, g.id, await previewMcpResume(cookie, g.id)));
  const resume04 = async () => {
    const { proof, until } = await admin("resume-preview", {});
    await admin("resume", { proof, until, confirm: true });
  };

  mark("A1 management and direct 04 HTTPS isolation");
  writeFileSync("/tmp/privkey.pem", pki.server.key, { mode: 0o600 });
  writeFileSync("/tmp/fullchain.pem", pki.server.cert, { mode: 0o600 });
  const app = spawn(process.execPath, ["dist/server.js"], { env: { ...process.env,
    SORACK_SUMMARY_API_ENABLED: "true", SORACK_SUMMARY_TRANSPORT: "direct",
    SORACK_SUMMARY_TLS_DIR: "/tmp", SORACK_SUMMARY_TLS_PORT: "3443", SORACK_SUMMARY_HOST: hostname + ":3443",
  } });
  record(app);
  await waitFor(async () => (await fetch(origin + "/api/health").catch(() => null))?.ok);
  for (const [path, method] of [[sessionPath, "POST"], [summaryPath, "GET"]]) {
    const mgmt = await fetch(origin + path, { method, headers: { cookie: "sorack_session=" + cookie } });
    assert.equal(mgmt.status, 404);
    assert.equal((await call({ port: 3443 }, null, { path, method })).status, 404);
  }

  if (process.argv[2] === "--rust") {
    mark("B1-B5 Rust integration");
    const { checkRust } = await import("/test-input/mcp-lab/rust-client.mjs");
    const rustServer = await listener();
    try {
      await checkRust({ pki, server: rustServer, grant: (peer, n) => grant(user, peer, 3600, n),
        sessions, successes, used, pause, approve, waitFor, sql });
      await resume04();
    } finally { await rustServer.close(); }
  }

  mark("A2 and A7 authenticated session, six counts, lifetimes and digests");
  const primary = await listener(), replica = await listener();
  const a = await grant(user, pki.a, 3600, 3), b = await grant(user, pki.b);
  const ca = new X509Certificate(pki.clientCa);
  for (const client of [pki.a, pki.sameKey, pki.unregistered]) {
    const leaf = new X509Certificate(client.cert);
    assert(leaf.checkIssued(ca) && leaf.verify(ca.publicKey));
    assert(leaf.validFromDate.getTime() <= Date.now() && Date.now() < leaf.validToDate.getTime());
    assert(leaf.keyUsage.includes("1.3.6.1.5.5.7.3.2"));
  }
  const other = fingerprints(pki.sameKey);
  assert.equal(other.peerHash, a.peerHash);
  assert.notEqual(other.leafHash, a.leafHash);
  assert.notEqual(fingerprints(pki.unregistered).peerHash, a.peerHash);
  const first = await issue(primary, pki.a, 3);
  const result = await read(replica, pki.a, first.token, 200);
  assert.deepEqual(JSON.parse(result.data), { ok: 0, warn: 0, err: 0, unknown: 0, unmonitored: 3, maintenance: 0 });
  const [stored] = await sessions(a);
  assert(!JSON.stringify(stored).includes(first.token));
  assert.equal(stored.expires_at - stored.issued_at, 300000);
  assert.equal(first.generation, await generation());
  assert.equal(first.revision, stored.revision);
  await grant(user, pki.shortGrant, 90);
  assert((await issue(primary, pki.shortGrant)).expiresInMs <= 90000);
  const expired = await grant(user, pki.expiredGrant, -30);
  await expect(call(primary, pki.expiredGrant), 403);
  assert.equal((await sessions(expired)).length, 0);
  const short = await grant(user, pki.short);
  const temporary = await issue(primary, pki.short);
  const deadline = new X509Certificate(pki.short.cert).validToDate.getTime();
  assert((await sessions(short))[0].expires_at.getTime() <= deadline);

  mark("A3 CA, usage, dates and registration");
  const initialCount = async () => (await sql`SELECT count(*)::int AS n FROM auth.mcp_sessions`)[0].n;
  const before = await initialCount();
  // Register even the bad identities to separate certificate validation
  // from an unrelated missing-grant denial. The alternate root is trusted
  // only after the explicit listener replacement at the end of the test.
  await expect(call(primary, null), 0);
  const alternate = await grant(user, pki.other);
  await expect(call(primary, pki.other), 0);
  for (const peer of [pki.future, pki.expired, pki.wrongPurpose]) {
    await grant(user, peer);
    await expect(call(primary, peer), 0, 403);
  }
  await expect(call(primary, pki.unregistered), 403);
  assert.equal(await initialCount(), before);

  mark("A4 strict route, headers and no fallback");
  for (const overrides of [
    { path: sessionPath + "?q=marker" }, { path: "/api/inventory" }, { method: "GET" },
    { method: "PUT" }, { path: "/internal//mcp/v1/session" },
    { headers: { cookie: "marker" } }, { headers: { host: "other.example.com" } },
    { headers: { host: hostname + ":1" } }, { headers: { "x-forwarded-for": "192.0.2.1" } },
    { headers: { "x-client-cert": "marker" } }, { headers: { authorization: "Bearer marker" } },
    { body: "marker" }, { token: first.token, headers: { authorization: ["Bearer " + first.token, "Bearer marker"] } },
  ]) await expect(call(primary, pki.a, overrides), 400, 403, 404);
  assert.equal(await initialCount(), before);

  mark("A5 peer binding, different leaf with same key, other token families");
  await read(primary, pki.b, first.token, 403);
  mark("P1 same key, different leaf and unpinned grants on both replicas");
  const legacy = await grant(user, pki.unregistered, 3600, 1, sql, false);
  const usage = async () => sql`SELECT last_used_at::text, attempt_times::text,
      (SELECT count(*) FROM auth.mcp_sessions WHERE connection_id = g.id) AS sessions,
      (SELECT count(*) FROM auth.mcp_reads WHERE connection_id = g.id AND reason = 'ok') AS reads
    FROM auth.mcp_connections g WHERE id IN (${a.id}, ${legacy.id}) ORDER BY id`;
  const snapshot = await usage();
  for (const server of [primary, replica]) {
    await expect(call(server, pki.sameKey), 403);
    await read(server, pki.sameKey, first.token, 403);
    await expect(call(server, pki.unregistered), 403);
    await read(server, pki.unregistered, first.token, 403);
  }
  assert.deepEqual(await usage(), snapshot);
  for (const token of [cookie, "dorack_summary_" + randomBytes(32).toString("base64url"),
    "dorack_" + randomBytes(32).toString("base64url")]) await read(primary, pki.a, token, 403);
  assert.equal(await used(a), 1);
  assert.equal(await used(b), 0);
  assert(result.ticket?.length, "expected a real TLS session ticket");
  const attempt = await call(replica, pki.a, { token: first.token, tlsSession: result.ticket });
  assert(attempt.resumed && attempt.status === 403, "resumed TLS must be rejected");
  assert.equal(await used(a), 1);

  mark("A8 shared read and separate issuance limits across two listeners");
  const burst = await grant(user, pki.burst);
  const servers = [primary, replica];
  const tokens = await Promise.all(Array.from({ length: 12 }, (_, i) => issue(servers[i%2], pki.burst)));
  const batch = await Promise.all(tokens.map((s,i) => read(servers[i%2], pki.burst, s.token, 200, 429)));
  assert.equal(batch.filter(r => r.status === 200).length, 6);
  assert.equal(await used(burst), 6);
  await expect(call(replica, pki.burst), 429);
  assert.equal((await sessions(burst)).length, 12);

  mark("A6 stop, revoke and archive while issuing");
  for (const action of ["race", "revoke", "archive"]) {
    const g = await grant(user, pki[action]);
    let pending;
    await sql.begin(async tx => {
      await tx`SELECT uid FROM inventory.nodes WHERE uid = ${g.uids[0]} FOR UPDATE`;
      pending = call(primary, pki[action]);
      await waitFor(async () => (await sql`SELECT 1 FROM pg_stat_activity
        WHERE wait_event_type = 'Lock' AND query ILIKE '%inventory%nodes%'`).length > 0);
      if (action === "race") await pause();
      if (action === "revoke") assert(await stopMcpConnection(cookie, g.id, "revoke"));
      if (action === "archive") await tx`UPDATE inventory.nodes SET archived_at = now() WHERE uid = ${g.uids[0]}`;
    });
    await expect(pending, 403, 503);
    assert.equal((await sessions(g)).length, 0);
    if (action === "race") {
      await expect(call(replica, pki.a), 403);
      await resume04();
      await expect(call(primary, pki.a), 403);
      const plan = await previewMcpResume(cookie, a.id);
      assert(await resumeMcpConnection(cookie, a.id, plan));
      await read(replica, pki.a, first.token, 403);
      await expect(call(primary, pki.b), 403);
    }
  }

  mark("A9 audit failure and unavailable control");
  const active = await issue(primary, pki.a, 3);
  await sql`ALTER TABLE auth.mcp_reads ADD CONSTRAINT lab_reject_tls CHECK (reason <> 'ok') NOT VALID`;
  try { await read(primary, pki.a, active.token, 503); }
  finally { await sql`ALTER TABLE auth.mcp_reads DROP CONSTRAINT lab_reject_tls`; }
  assert.equal(await successes(a), 1);
  await sql`ALTER TABLE auth.summary_control RENAME TO summary_control_unavailable`;
  try {
    await read(replica, pki.a, active.token, 503);
    await expect(call(primary, pki.a), 503);
  } finally { await sql`ALTER TABLE auth.summary_control_unavailable RENAME TO summary_control`; }
  await sql`ALTER TABLE auth.mcp_connections RENAME COLUMN leaf_hash TO pin_unavailable`;
  try {
    await expect(call(primary, pki.a), 503);
    await read(replica, pki.a, active.token, 503);
  } finally { await sql`ALTER TABLE auth.mcp_connections RENAME COLUMN pin_unavailable TO leaf_hash`; }
  let waiting;
  await sql.begin(async tx => {
    await tx`LOCK TABLE auth.mcp_reads IN ACCESS EXCLUSIVE MODE`;
    const old = await generation();
    waiting = call(primary, pki.a, { token: active.token });
    await waitFor(async () => (await sql`SELECT 1 FROM pg_stat_activity
      WHERE wait_event_type = 'Lock' AND query ILIKE '%mcp_reads%'`).length > 0);
    await pause();
    assert.equal(await generation(), old + 1);
  });
  await expect(waiting, 403);
  assert.equal(await successes(a), 1);
  await approve(a);
  await approve(b);
  await approve(short);
  await read(primary, pki.a, active.token, 403);

  mark("A10 real expiry, rotation and retirement of held requests");
  const current = await issue(primary, pki.b);
  assert.equal((await sessions(b)).length, 1);
  async function interrupt(server, grant, client, token, change) {
    const n = await used(grant);
    const ok = await successes(grant);
    let request;
    await sql.begin(async tx => {
      await tx`SELECT uid FROM inventory.nodes WHERE uid = ${grant.uids[0]} FOR UPDATE`;
      request = call(server, client, { token });
      await waitFor(async () => await used(grant) === n + 1);
      await change();
    });
    await expect(request, 0, 403, 503);
    await waitFor(async () => (await sql`SELECT 1 FROM pg_stat_activity
      WHERE wait_event_type = 'Lock' AND query ILIKE '%inventory%nodes%'`).length === 0);
    assert.equal(await successes(grant), ok);
  }
  // Issue after explicit reapproval. No test clock inside the server.
  await read(primary, pki.short, temporary.token, 403);
  const expiring = await issue(primary, pki.short);
  await delay(Math.max(0, deadline - Date.now() - 4500));
  await interrupt(primary, short, pki.short, expiring.token, () => delay(Math.max(0, deadline - Date.now() + 150)));
  await expect(call(primary, pki.short), 0, 403);
  await interrupt(primary, b, pki.b, current.token, () => primary.close());
  await expect(call(primary, pki.b), 0);
  const rotated = await listener(pki.rotated);
  await read(rotated, pki.b, current.token, 200);
  await interrupt(rotated, b, pki.b, current.token, () => rotated.close());
  const replaced = await listener(pki.rotated, pki.alternateCa);
  await read(replaced, pki.b, current.token, 0);
  await expect(call(replaced, pki.b), 0);
  await approve(alternate);
  await issue(replaced, pki.other);
  await replaced.close();
  await replica.close();

  mark("P2 independent database approves the other leaf only");
  await reverseControl();

  // Include the Rust integration listener in the log scan below.
  for (const value of ["dorack_mcp_", "PRIVATE_TEST_MARKER", first.token, active.token, current.token, a.peerHash, cookie,
    "BEGIN PRIVATE KEY", "BEGIN CERTIFICATE", "transport-marker", a.uids[0], a.leafHash, other.leafHash]) {
    assert(!logs.includes(value), "unexpected server log marker");
  }
  console.log("ok: A1-A10 isolated mTLS, binding, expiry, quota, stop, audit and replacement");
}
let code = 0;
try { await tests(); }
catch (err) {
  console.error(phase, err.name, err.code, err.cause?.code,
    err.stack?.split("\n").filter(line => line.includes("at ") && /test-mcp-transport|rust-client/.test(line)).slice(0,5));
  code = 1;
} finally {
  for (const child of children) child.kill();
  await sql.end({ timeout: 2 });
}
process.exit(code);
