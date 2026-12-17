// Run via "docker compose run --rm --no-deps -T --entrypoint node sorack
// --input-type=module" with this file on stdin in a disposable project.
// No published ports. The loopback peer simulates a TLS terminator.
// Never run this fault-injection suite on a shared database.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { request } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import postgres from "postgres";

assert.equal(process.env.POSTGRES_DB, "summary_c1_test");
assert.equal(process.env.SUMMARY_TEST, "disposable");
assert.equal(process.env.POSTGRES_HOST, "postgres");
assert.equal(process.env.SORACK_HEALTH_ENABLED, "false");
const sql = postgres({ host: "postgres", database: process.env.POSTGRES_DB,
  username: process.env.POSTGRES_USERNAME, password: process.env.POSTGRES_PASSWORD, onnotice() {} });
const children = [];
const endpoint = "/api/v1/status-summary";
const proxy = { "x-forwarded-proto": "https", "x-forwarded-for": "192.0.2.20" };
let logs = "";
async function start(port, enabled, peer = "127.0.0.1", secret = process.env.SORACK_AUTH_SECRET) {
  const child = spawn(process.execPath, ["dist/server.js"], { env: { ...process.env,
    PORT: String(port), SORACK_SUMMARY_API_ENABLED: String(enabled), SORACK_SUMMARY_TRUSTED_PROXY_IP: peer,
    SORACK_AUTH_SECRET: secret,
  } });
  children.push(child);
  for (const stream of [child.stdout, child.stderr]) stream.on("data", b => { logs += b; });
  for (let i = 0; i < 150; ++i) {
    if (child.exitCode !== null) throw new Error("test server stopped during startup");
    try {
      if ((await fetch("http://127.0.0.1:" + port + "/api/health")).ok) return;
    } catch { /* waiting for migrations */ }
    await delay(100);
  }
  throw new Error("test server not ready");
}

function call({ port = 3001, path = endpoint, method = "GET", headers = {}, body, forward = true } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: "127.0.0.1", port, path, method,
      headers: { ...(forward ? proxy : {}), ...headers } }, res => {
      let data = "";
      res.on("data", chunk => { data += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, data }));
    });
    req.on("error", reject);
    req.end(body);
  });
}
async function check(status, options) {
  const r = await call(options);
  assert.equal(r.status, status, "expected " + status + ", got " + r.status);
  assert.equal(r.headers["cache-control"], "no-store");
  assert.equal(r.headers["x-content-type-options"], "nosniff");
  assert.equal(r.headers["access-control-allow-origin"], undefined);
  if (status === 401) assert.equal(r.headers["www-authenticate"], "Bearer");
  if (status === 405) {
    assert.equal(r.headers.allow, "GET");
    assert.equal(r.data, "");
  } else if (status !== 200) {
    assert.deepEqual(JSON.parse(r.data), { error: ({ 400: "invalid_request", 401: "unauthorized",
      403: "forbidden", 404: "not_found", 429: "rate_limited", 503: "unavailable" })[status] });
  }
  return r;
}

try {
  await start(3001, true);
  await start(3002, true);
  await start(3003, false);
  await start(3004, true, "192.0.2.42");
  await start(3005, true, "127.0.0.1", "");
  await start(3006, true, "127.0.0.1", "replace-with-random-base64-secret");
  const { createSession } = await import("./dist/lib/session.js");
  const [{ id: user }] = await sql`SELECT id FROM auth.users LIMIT 1`;
  const cookie = "sorack_session=" + await createSession(user);
  async function admin(path, data, status, method = "POST") {
    const r = await call({ path: "/api/" + path, method, body: JSON.stringify(data), forward: false,
      headers: { cookie, origin: "http://127.0.0.1:3001", "x-dorack-ui": "summary-keys",
        "content-type": "application/json" } });
    assert.equal(r.status, status, path + " returned " + r.status);
    return JSON.parse(r.data);
  }

  const node = await admin("nodes", { id: "audit-" + randomUUID(), name: "private-fixture", type: "host" }, 201);
  const draft = await admin("summary-keys/preview", { name: "scope-test", nodeUids: [node.uid],
    expiresAt: new Date(Date.now() + 3600000).toISOString() }, 200);
  const { id, key } = await admin("summary-keys/issue", { previewId: draft.previewId, confirm: true }, 201);
  const authorization = "Bearer " + key;
  const headers = { authorization };
  const requestKey = { headers };
  const legacy = await admin("keys", { name: "automation", scope: "read" }, 201);
  const [initial] = await sql`SELECT external_allowed_at FROM auth.summary_keys WHERE id = ${id}`;
  assert.equal(initial.external_allowed_at, null);
  await check(404, { ...requestKey, port: 3003 });
  await check(404, { ...requestKey, port: 3004 });
  await check(404, { ...requestKey, port: 3005 });
  await check(404, { ...requestKey, port: 3006 });
  await check(404, { ...requestKey, forward: false });
  await check(404, { headers: { ...headers, "x-forwarded-proto": "http" } });
  await check(404, { headers: { ...headers, "x-forwarded-for": "192.0.2.20, 192.0.2.21" } });
  await check(403, requestKey);
  // Stand-in for 04-C2 approval. No application route can set it in C1.
  await sql`UPDATE auth.summary_keys SET external_allowed_at = now() WHERE id = ${id}`;
  for (const method of ["HEAD", "OPTIONS", "POST", "DELETE"]) await check(405, { method, headers });
  await check(404, { path: endpoint + "/other", headers });
  await check(400, { path: endpoint + "?marker=private-query-fixture", headers });
  await check(400, { headers: { ...headers, "content-length": "2" }, body: "{}" });
  await check(400, { headers: { ...headers, "x-http-method-override": "POST" } });
  for (const bad of [{}, { cookie }, { authorization, cookie }, { authorization: "Bearer " + legacy.key },
    { authorization: [authorization, authorization] }, { authorization: "Basic invalid" },
    { authorization: authorization + " extra" }, { authorization, origin: "https://example.com" },
    { authorization, "x-api-key": "unrelated" }]) await check(401, { headers: bad });
  assert.equal((await call({ path: "/api/inventory", headers })).status, 401);
  const state = async () => (await sql`SELECT last_used_at, cardinality(attempt_times) AS used
    FROM auth.summary_keys WHERE id = ${id}`)[0];
  assert.deepEqual({ ...await state() }, { last_used_at: null, used: 0 });

  const burst = await Promise.all(Array.from({ length: 12 }, (_, i) =>
    call({ headers, port: 3001 + i % 2 })));
  const statuses = burst.map(r => r.status).sort();
  assert.deepEqual(statuses, [...Array(6).fill(200), ...Array(6).fill(429)]);
  for (const r of burst) {
    if (r.status === 200) assert.deepEqual(JSON.parse(r.data), draft.summary);
    else assert.ok(Number(r.headers["retry-after"]) > 0 && Number(r.headers["retry-after"]) <= 60);
  }
  const audit = () => sql`SELECT * FROM auth.summary_reads WHERE key_id = ${id}`;
  const events = await audit();
  assert.equal(events.filter(e => e.reason === "ok").length, 6);
  const limits = events.filter(e => e.reason === "rate_limited");
  assert.ok(limits.length >= 1 && limits.length <= 2);
  assert.equal(limits.reduce((n, e) => n + e.attempts, 0), 6);
  const last = await state();
  assert.ok(last.last_used_at);
  await check(429, requestKey);
  assert.deepEqual(await state(), last);

  // Age exactly one slot out of the rolling window without a minute-long sleep.
  await sql`UPDATE auth.summary_keys SET attempt_times[1] =
    floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint - 60000 WHERE id = ${id}`;
  await check(200, requestKey);
  await check(429, requestKey);
  await sql`UPDATE auth.summary_keys SET attempt_times = '{}' WHERE id = ${id}`;

  const prior = await state();
  await sql`ALTER TABLE auth.summary_reads ADD CONSTRAINT test_no_success CHECK (reason <> 'ok') NOT VALID`;
  try {
    await check(503, requestKey);
    const after = await state();
    assert.deepEqual(after.last_used_at, prior.last_used_at);
    assert.equal(after.used, 1);
  } finally {
    await sql`ALTER TABLE auth.summary_reads DROP CONSTRAINT test_no_success`;
  }
  await check(200, requestKey);
  await sql`UPDATE auth.summary_keys SET policy_version = 2 WHERE id = ${id}`;
  await check(403, requestKey);
  await sql`UPDATE auth.summary_keys SET policy_version = 1 WHERE id = ${id}`;
  const { pruneSummaryReads } = await import("./dist/lib/summary-reads.js");
  await sql`UPDATE auth.summary_reads SET occurred_at = now() - interval '31 days'
    WHERE key_id = ${id} AND reason = 'ok'`;
  await pruneSummaryReads();
  assert.equal((await audit()).some(e => e.reason === "ok"), false);

  // Ingress budgets are independent of valid-key quotas.
  const anonymous = { headers: { "x-forwarded-for": "198.51.100.42" } };
  for (let i = 0; i < 60; ++i) await check(401, anonymous);
  await check(429, anonymous);
  await check(200, requestKey);
  const previous = await state();
  // Hold the selected node while the API reserves a slot. A revoke can
  // commit independently and must win even if the first grant read passed.
  let pending;
  await sql.begin(async tx => {
    await tx`SELECT uid FROM inventory.nodes WHERE uid = ${node.uid} FOR UPDATE`;
    pending = call(requestKey);
    for (let i = 0; i < 100; ++i) {
      if ((await state()).used > previous.used) break;
      await delay(20);
    }
    assert.equal((await state()).used, previous.used + 1);
    await admin("summary-keys/" + id, undefined, 200, "DELETE");
  });
  assert.equal((await pending).status, 401);
  await check(401, requestKey);
  assert.deepEqual((await state()).last_used_at, previous.last_used_at);
  assert.equal((await state()).used, previous.used + 1);

  // Even an externally allowed key stays suspended after a node is restored.
  const extra = await admin("summary-keys/preview", { name: "archive-test", nodeUids: [node.uid],
    expiresAt: new Date(Date.now() + 3600000).toISOString() }, 200);
  const second = await admin("summary-keys/issue", { previewId: extra.previewId, confirm: true }, 201);
  const other = { headers: { authorization: "Bearer " + second.key } };
  await sql`UPDATE auth.summary_keys SET external_allowed_at = now() WHERE id = ${second.id}`;
  await check(200, other);
  const { archivedAt } = await admin("nodes/" + node.id, undefined, 200, "DELETE");
  await check(401, other);
  await admin("nodes/archive/restore", { id: node.id, uid: node.uid, archivedAt }, 200);
  await check(401, other);
  const expiry = await admin("summary-keys/preview", { name: "short-lived", nodeUids: [node.uid],
    expiresAt: new Date(Date.now() + 3600000).toISOString() }, 200);
  const expired = await admin("summary-keys/issue", { previewId: expiry.previewId, confirm: true }, 201);
  await sql`UPDATE auth.summary_keys SET external_allowed_at = now(), issued_at = now() - interval '1 hour',
    expires_at = now() WHERE id = ${expired.id}`;
  await check(401, { headers: { authorization: "Bearer " + expired.key } });
  const saved = JSON.stringify(await sql`SELECT * FROM auth.summary_reads`);
  for (const marker of [key, second.key, expired.key, cookie, legacy.key, node.uid, "private-fixture", "private-query-fixture",
    "198.51.100.42", "192.0.2.20", "unmonitored"]) {
    assert.ok(!saved.includes(marker) && !logs.includes(marker), "unexpected sensitive test marker");
  }
  console.log("ok: disabled, transport, auth isolation, two replicas, 6/12, 429, rollback, retention, revoke race, archive and redaction");
} finally {
  for (const child of children) child.kill();
  await sql.end();
}
process.exit(0);
