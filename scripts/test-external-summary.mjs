// Run via "docker compose run --rm --no-deps -T --entrypoint node dorack
// --input-type=module" with this file on stdin in a disposable project.
// No published ports. The loopback peer simulates a TLS terminator.
// Never run this fault-injection suite on a shared database.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { request } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import postgres from "postgres";

assert.equal(process.env.POSTGRES_DB, "summary_c1_test");
assert.equal(process.env.SUMMARY_TEST, "disposable");
assert.equal(process.env.POSTGRES_HOST, "postgres");
assert.equal(process.env.DORACK_HEALTH_ENABLED, "false");
const sql = postgres({ host: "postgres", database: process.env.POSTGRES_DB,
  username: process.env.POSTGRES_USERNAME, password: process.env.POSTGRES_PASSWORD, onnotice() {} });
const children = [];
const endpoint = "/api/v1/status-summary";
const host = "summary.example.com";
const proxy = { host, "x-forwarded-proto": "https", "x-forwarded-for": "192.0.2.20" };
let logs = "";
async function start(port, enabled, peer = "127.0.0.1", secret = process.env.DORACK_AUTH_SECRET, authority = host, overrides = {}) {
  const child = spawn(process.execPath, ["dist/server.js"], { env: { ...process.env,
    PORT: String(port), DORACK_SUMMARY_API_ENABLED: String(enabled), DORACK_SUMMARY_TRUSTED_PROXY_IP: peer,
    DORACK_AUTH_SECRET: secret, DORACK_SUMMARY_HOST: authority, ...overrides,
  } });
  children.push(child);
  for (const stream of [child.stdout, child.stderr]) stream.on("data", b => { logs += b; });
  for (let i = 0; i < 150; ++i) {
    if (child.exitCode !== null) throw new Error("test server stopped during startup");
    try {
      if ((await fetch("http://127.0.0.1:" + port + "/api/health")).ok) return child;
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
    req.setTimeout(12000, () => req.destroy(new Error("test request timed out")));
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
  const mcp = { DORACK_MCP_UI_ORIGIN: "https://admin.example.com", DORACK_COOKIE_SECURE: "true" };
  await start(3005, true, "127.0.0.1", "", host, mcp);
  await start(3006, true, "127.0.0.1", "replace-with-random-base64-secret", host, mcp);
  await start(3009, true, "127.0.0.1", " change-me-random-secret\n", host, mcp);
  await start(3007, true, "127.0.0.1", undefined, "");
  const { createSession } = await import("./dist/lib/session.js");
  const [{ id: user }] = await sql`SELECT id FROM auth.users LIMIT 1`;
  const cookie = "dorack_session=" + await createSession(user);
  async function admin(path, data, status, method = "POST") {
    const r = await call({ path: "/api/" + path, method, body: JSON.stringify(data), forward: false,
      headers: { cookie, origin: "http://127.0.0.1:3001", "x-dorack-ui": "summary-keys",
        "content-type": "application/json" } });
    assert.equal(r.status, status, path + " returned " + r.status);
    return JSON.parse(r.data);
  }

  await admin("summary-keys/tls-recheck", {}, 403);
  const node = await admin("nodes", { id: "audit-" + randomUUID(), name: "private-fixture", type: "host" }, 201);
  const draft = await admin("summary-keys/preview", { name: "scope-test", nodeUids: [node.uid],
    expiresAt: new Date(Date.now() + 3600000).toISOString() }, 200);
  const { id, key } = await admin("summary-keys/issue", { previewId: draft.previewId, confirm: true }, 201);
  const authorization = "Bearer " + key;
  const headers = { authorization };
  const requestKey = { headers };
  // Simulate an upgrade with a previously valid write key still in storage.
  const retired = "dorack_key_" + randomUUID();
  const digest = createHash("sha256").update(retired + process.env.DORACK_AUTH_SECRET).digest("hex");
  await sql`INSERT INTO auth.api_tokens (name, scope, token_hash) VALUES ('retired', 'write', ${digest})`;
  for (const extra of [{}, { cookie }]) {
    const r = await call({ path: "/api/inventory", forward: false,
      headers: { ...extra, authorization: "Bearer " + retired } });
    assert.equal(r.status, 401);
  }
  assert.equal((await sql`SELECT last_used_at FROM auth.api_tokens WHERE token_hash=${digest}`)[0].last_used_at, null);
  const [initial] = await sql`SELECT external_allowed_at FROM auth.summary_keys WHERE id = ${id}`;
  assert.equal(initial.external_allowed_at, null);
  await check(404, { ...requestKey, port: 3003 });
  await check(404, { ...requestKey, port: 3004 });
  for (const port of [3005, 3006, 3009]) {
    await check(404, { ...requestKey, port });
    await check(404, { path: "/.well-known/oauth-protected-resource/mcp", port });
    await check(404, { path: "/mcp", method: "POST", port });
  }
  console.log("ok: missing and sample secrets disable summary, discovery and MCP");
  await check(404, { ...requestKey, port: 3007 });
  await check(404, { headers: { ...headers, host: "admin.example.com", "x-forwarded-host": host } });
  await check(404, { path: "/", headers: { host: host + "." } });
  await check(404, { path: "/api/health", headers: { host: host + ":8080" } });
  await check(403, { headers: { ...headers, host: host.toUpperCase() + ":443" } });
  for (const path of ["/", "/api/auth/me", "/api/inventory", "/api/summary-keys", "/api/health"]) {
    await check(404, { path, headers });
  }
  await check(404, { headers: { ...headers, "x-forwarded-proto": ["https", "https"] } });
  await check(404, { headers: { ...headers, "x-forwarded-for": ["192.0.2.20", "192.0.2.21"] } });
  await check(404, { ...requestKey, forward: false });
  await check(404, { headers: { ...headers, "x-forwarded-proto": "http" } });
  await check(404, { headers: { ...headers, "x-forwarded-for": "192.0.2.20, 192.0.2.21" } });
  await check(403, requestKey);
  const review = keyId => admin("summary-keys/" + keyId + "/access-preview", {}, 200);
  const allow = (keyId, { proof, until }, status = 200) =>
    admin("summary-keys/" + keyId + "/allow", { proof, until, confirm: true }, status);
  const activity = (filter, cursor = "") => admin("summary-keys/" + id + "/activity?filter=" + filter + cursor,
    undefined, 200, "GET");
  const preview = await review(id);
  assert.deepEqual(preview.summary, draft.summary);
  assert.equal(preview.limit, 6);
  assert.equal(preview.overlap, false);
  assert.ok(!JSON.stringify(preview).includes(key));
  const post = (port, session, data) => call({ port, path: "/api/summary-keys/" + id + "/allow",
    method: "POST", body: JSON.stringify(data), forward: false, headers: {
      cookie: session, origin: "http://127.0.0.1:" + port, "x-dorack-ui": "summary-keys",
      "content-type": "application/json",
    } });
  const consent = { proof: preview.proof, until: preview.until, confirm: true };
  assert.equal((await post(3003, cookie, consent)).status, 403);
  assert.equal((await post(3001, "dorack_session=" + await createSession(user), consent)).status, 409);
  assert.equal((await post(3001, cookie, { ...consent, confirm: false })).status, 400);
  assert.equal((await post(3001, cookie, { ...consent, until: Date.now() - 1 })).status, 409);
  assert.equal((await post(3001, cookie, { ...consent, nodeUids: [] })).status, 400);
  await sql`UPDATE auth.summary_keys SET policy_version = 2 WHERE id = ${id}`;
  await allow(id, preview, 409);
  await sql`UPDATE auth.summary_keys SET policy_version = 1 WHERE id = ${id}`;
  await sql`ALTER TABLE auth.summary_reads ADD CONSTRAINT test_no_approval CHECK (operation <> 'allow') NOT VALID`;
  try {
    await allow(id, preview, 503);
    await check(403, requestKey);
  } finally {
    await sql`ALTER TABLE auth.summary_reads DROP CONSTRAINT test_no_approval`;
  }
  const approvals = await Promise.all([3001, 3002].map(p => post(p, cookie, consent)));
  assert.deepEqual(approvals.map(r => r.status).sort(), [200, 409]);
  await allow(id, preview, 409);
  assert.equal((await activity("allowed")).items.length, 0);
  assert.deepEqual((await activity("management")).items.map(r => r.reason), ["enabled", "issued"]);
  assert.equal((await sql`SELECT * FROM auth.summary_reads WHERE key_id = ${id} AND operation = 'allow'`).length, 1);
  for (const method of ["HEAD", "OPTIONS", "POST", "DELETE"]) await check(405, { method, headers });
  await check(404, { path: endpoint + "/other", headers });
  await check(400, { path: endpoint + "?marker=private-query-fixture", headers });
  await check(400, { headers: { ...headers, "content-length": "2" }, body: "{}" });
  await check(400, { headers: { ...headers, "x-http-method-override": "POST" } });
  for (const bad of [{}, { cookie }, { authorization, cookie }, { authorization: "Bearer " + retired },
    { authorization: [authorization, authorization] }, { authorization: "Basic invalid" },
    { authorization: authorization + " extra" }, { authorization, origin: "https://example.com" },
    { authorization, "x-api-key": "unrelated" }]) await check(401, { headers: bad });
  assert.equal((await call({ path: "/api/inventory", headers, forward: false })).status, 401);
  const state = async () => (await sql`SELECT last_used_at, cardinality(attempt_times) AS used
    FROM auth.summary_keys WHERE id = ${id}`)[0];
  assert.deepEqual({ ...await state() }, { last_used_at: null, used: 0 });
  const pause = () => admin("summary-keys/pause", { confirm: true }, 200);
  const recovery = () => admin("summary-keys/resume-preview", {}, 200);
  const resume = ({ proof, until }, status = 200) =>
    admin("summary-keys/resume", { proof, until, confirm: true }, status);
  const manage = (path, data, session, port = 3001) => call({ port, path: "/api/summary-keys/" + path,
    method: "POST", forward: false, body: JSON.stringify(data), headers: {
      ...session, origin: "http://127.0.0.1:" + port, "x-dorack-ui": "summary-keys",
      "content-type": "application/json",
    } });
  const otherSession = { cookie: "dorack_session=" + await createSession(user) };
  await admin("summary-keys/pause", { confirm: false }, 400);
  assert.equal((await manage("pause", { confirm: true }, { authorization: "Bearer " + retired })).status, 401);
  assert.equal((await manage("pause", { confirm: true }, { cookie, authorization })).status, 401);
  // Pause while the first replica is blocked on a node. Even a complete
  // pause/resume cycle must prevent the old request from returning data.
  let stalled;
  await sql.begin(async tx => {
    await tx`SELECT uid FROM inventory.nodes WHERE uid = ${node.uid} FOR UPDATE`;
    stalled = call(requestKey);
    for (let i = 0; i < 100 && !(await state()).used; ++i) await delay(20);
    assert.equal((await state()).used, 1);
    assert.equal((await manage("pause", { confirm: true }, { cookie }, 3002)).status, 200);
    for (const port of [3001, 3002]) await check(404, { headers, port });
    await admin("summary-keys/" + id + "/access-preview", {}, 409);
    const plan = await recovery();
    assert.ok(plan.rows.some(r => r.id === id));
    assert.ok(!JSON.stringify(plan).includes(key));
    const payload = { confirm: true, proof: plan.proof, until: plan.until };
    assert.equal((await manage("resume", payload, otherSession)).status, 409);
    assert.equal((await manage("resume", payload, { cookie }, 3003)).status, 403);
    await resume({ ...plan, until: Date.now() - 1 }, 409);
    await pause();
    await resume(plan, 409);
    await resume(await recovery());
    await resume(plan, 409);
  });
  assert.equal((await stalled).status, 404);
  assert.deepEqual({ ...await state() }, { last_used_at: null, used: 1 });
  await sql`UPDATE auth.summary_keys SET attempt_times = '{}' WHERE id = ${id}`;

  const burst = await Promise.all(Array.from({ length: 12 }, (_, i) =>
    call({ headers, port: 3001 + i % 2 })));
  const statuses = burst.map(r => r.status).sort();
  assert.deepEqual(statuses, [...Array(6).fill(200), ...Array(6).fill(429)]);
  for (const r of burst) {
    if (r.status === 200) assert.deepEqual(JSON.parse(r.data), draft.summary);
    else assert.ok(Number(r.headers["retry-after"]) > 0 && Number(r.headers["retry-after"]) <= 60);
  }
  const audit = () => sql`SELECT * FROM auth.summary_reads WHERE key_id = ${id} AND operation = 'read'`;
  const successes = await activity("allowed");
  assert.equal(successes.items.reduce((n, e) => n + e.count, 0), 6);
  assert.ok(successes.items.every(e => e.reason === "ok"));
  const denied = await activity("denied");
  assert.equal(denied.items.filter(e => e.reason === "rate_limited").reduce((n, e) => n + e.count, 0), 6);
  assert.ok(denied.items.every(e => !["ok", "issued", "enabled"].includes(e.reason)));
  await admin("summary-keys/" + id + "/activity?filter=unknown", undefined, 400, "GET");
  await admin("summary-keys/" + randomUUID() + "/activity", undefined, 404, "GET");
  assert.equal((await call({ path: "/api/summary-keys/" + id + "/activity", forward: false,
    headers: { authorization: "Bearer " + retired, "x-dorack-ui": "summary-keys" } })).status, 401);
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
    await pause();
    await check(404, requestKey);
    await resume(await recovery());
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
    WHERE key_id = ${id} AND reason = 'ok' AND operation = 'read'`;
  assert.equal((await activity("allowed")).items.length, 0);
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
  const secondReview = await review(second.id);
  await allow(second.id, preview, 409);
  await allow(second.id, secondReview);
  await check(200, other);
  const pendingApproval = async (name, overlap = true) => {
    const draft = await admin("summary-keys/preview", { name, nodeUids: [node.uid],
      expiresAt: new Date(Date.now() + 3600000).toISOString() }, 200);
    const { id, key } = await admin("summary-keys/issue", { previewId: draft.previewId, confirm: true }, 201);
    const proposal = await review(id);
    assert.equal(proposal.overlap, overlap);
    return { id, key, proposal };
  };
  const revoked = await pendingApproval("revoke-before-allow");
  await admin("summary-keys/" + revoked.id, undefined, 200, "DELETE");
  await allow(revoked.id, revoked.proposal, 409);
  const suspended = await pendingApproval("archive-before-allow");
  const { archivedAt } = await admin("nodes/" + node.id, undefined, 200, "DELETE");
  await allow(suspended.id, suspended.proposal, 409);
  await check(401, other);
  await admin("nodes/archive/restore", { id: node.id, uid: node.uid, archivedAt }, 200);
  await allow(suspended.id, suspended.proposal, 409);
  await check(401, other);
  const expiry = await admin("summary-keys/preview", { name: "short-lived", nodeUids: [node.uid],
    expiresAt: new Date(Date.now() + 3600000).toISOString() }, 200);
  const expired = await admin("summary-keys/issue", { previewId: expiry.previewId, confirm: true }, 201);
  const expiredReview = await review(expired.id);
  await sql`UPDATE auth.summary_keys SET issued_at = now() - interval '1 hour',
    expires_at = now() WHERE id = ${expired.id}`;
  await allow(expired.id, expiredReview, 409);
  await check(401, { headers: { authorization: "Bearer " + expired.key } });
  await sql`INSERT INTO auth.summary_reads (key_id, policy_version, reason, occurred_at)
    SELECT ${id}, 1, 'ok', now() - n * interval '1 minute' FROM generate_series(1, 35) AS n`;
  const page = await activity("allowed");
  assert.equal(page.items.length, 30);
  const next = await activity("allowed", "&before=" + page.before);
  assert.equal(next.before, null);
  assert.ok(page.items.at(-1).at > next.items[0].at);
  assert.equal([...page.items, ...next.items].reduce((n, e) => n + e.count, 0), 36);
  const beforeStop = await pendingApproval("restart-test", false);
  await allow(beforeStop.id, beforeStop.proposal);
  const held = await pendingApproval("review-before-stop");
  await pause();
  await start(3008, true);
  await admin("summary-keys/" + beforeStop.id + "/preview", undefined, 200, "GET");
  await check(404, { port: 3008, headers: { authorization: "Bearer " + beforeStop.key } });
  // One request above, plus 299 from five other sources. The next source
  // encounters the process budget, even with the global stop in effect.
  for (let i = 0; i < 299; ++i) {
    await check(404, { port: 3008, headers: { "x-forwarded-for": "192.0.2." + (30 + i % 5) } });
  }
  await check(429, { port: 3008, headers: { "x-forwarded-for": "192.0.2.40" } });
  await check(404, { port: 3002, headers: { "x-forwarded-for": "192.0.2.40" } });
  await allow(held.id, held.proposal, 409);
  const changed = await recovery();
  await admin("summary-keys/" + beforeStop.id, undefined, 200, "DELETE");
  await resume(changed, 409);
  const empty = await recovery();
  assert.ok(!empty.rows.some(row => [beforeStop.id, id, second.id, expired.id].includes(row.id)));
  await resume(empty);
  await allow(held.id, held.proposal, 409);
  await allow(held.id, await review(held.id));
  // A control store outage must never fall back to an in-memory "running".
  await sql`ALTER TABLE auth.summary_control RENAME TO summary_control_unavailable`;
  try {
    await check(503, { headers: { authorization: "Bearer " + held.key } });
    await admin("summary-keys/pause", { confirm: true }, 503);
  } finally {
    await sql`ALTER TABLE auth.summary_control_unavailable RENAME TO summary_control`;
  }
  if (process.env.SUMMARY_TEST_HTTPS === "true") {
    const { checkHttps } = await import("/test-input/test-summary-https.mjs");
    await checkHttps({ key: held.key, summary: draft.summary, pause,
      resume: async () => resume(await recovery()) });
  }
  await admin("summary-keys/" + held.id, undefined, 200, "DELETE");
  if (process.env.SUMMARY_TEST_DIRECT === "true") {
    const { checkDirect } = await import("/test-input/test-summary-direct.mjs");
    const grant = await pendingApproval("direct-https", false);
    await checkDirect({ start, call, cookie, id: grant.id, key: grant.key, summary: draft.summary });
    await admin("summary-keys/" + grant.id, undefined, 200, "DELETE");
    for (const marker of [grant.key, "/test-input/", "BEGIN PRIVATE KEY", "BEGIN CERTIFICATE"]) {
      assert.ok(!logs.includes(marker), "unexpected TLS log marker");
    }
  }
  const saved = JSON.stringify([await activity("all"), await sql`SELECT * FROM auth.summary_reads`]);
  for (const marker of [key, second.key, expired.key, held.key, beforeStop.key, preview.proof, cookie, retired, node.uid, "private-fixture", "private-query-fixture",
    "198.51.100.42", "192.0.2.20", "private-cookie-fixture", "unmonitored"]) {
    assert.ok(!saved.includes(marker) && !logs.includes(marker), "unexpected sensitive test marker");
  }
  console.log("ok: isolated host, auth, two replicas, 6/12, rollback, retention, revoke race, archive, emergency stop, restart and reviewed resume");
} finally {
  for (const child of children) child.kill();
  await sql.end();
}
process.exit(0);
