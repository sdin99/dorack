// Run inside a disposable Compose app with SUMMARY_KEYS_TEST=disposable.
// Uses synthetic nodes and local sessions. Never print credentials.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

assert.equal(process.env.SUMMARY_KEYS_TEST, "disposable");
const origin = "http://127.0.0.1:3001";
const ui = { origin, "x-dorack-ui": "summary-keys" };
async function request(path, method, data, headers = ui) {
  return fetch(origin + "/api/" + path, {
    method, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(data),
  });
}
async function login() {
  const response = await request("auth/login", "POST", {
    username: process.env.DORACK_ADMIN_USERNAME, password: process.env.DORACK_ADMIN_PASSWORD,
  });
  assert.equal(response.status, 200);
  return response.headers.get("set-cookie").split(";")[0];
}
const session = { ...ui, cookie: await login() };
async function call(path, method = "GET", data, expected = 200, headers = session) {
  const res = await request(path, method, data, headers);
  assert.equal(res.status, expected, method + " " + path + " returned " + res.status);
  if (path.startsWith("summary-keys") && expected < 400) assert.equal(res.headers.get("cache-control"), "no-store");
  return res.json();
}

const root = "summary-keys";
assert.equal((await request("v1/status-summary", "GET", undefined, session)).status, 404);
const prefix = "scope-" + randomUUID();
const create = id => call("nodes", "POST", { id, type: "host", name: id }, 201);
const a = await create(prefix);
const b = await create(prefix + "-b");
const plan = { name: "Example", nodeUids: [a.uid, b.uid], expiresAt: new Date(Date.now() + 3600000).toISOString() };
const preview = (data = plan, status = 200, headers) => call(root + "/preview", "POST", data, status, headers);
const issue = (previewId, status = 201, headers) => call(root + "/issue", "POST", { previewId, confirm: true }, status, headers);
const lookup = id => call(root).then(rows => rows.find(k => k.id === id));
const impact = () => call("nodes/archive/preview", "POST", { ids: [a.id] });
const before = await impact();
await preview(plan, 403, { ...session, origin: "https://example.com" });
await preview(plan, 403, { cookie: session.cookie, origin });
await preview(plan, 401, { ...session, authorization: "Basic invalid" });
await preview(plan, 401, ui);
for (const override of [
  { scope: "write" }, { expiresAt: null }, { expiresAt: new Date(0).toISOString() },
  { expiresAt: new Date(Date.now() + 91 * 86400000).toISOString() },
  { nodeUids: [] }, { nodeUids: [a.uid, a.uid] }, { nodeUids: [a.id] },
]) await preview({ ...plan, ...override }, 400);
await preview({ ...plan, nodeUids: [randomUUID()] }, 409);
const { previewId, summary } = await preview();
assert.deepEqual(summary, { ok: 0, warn: 0, err: 0, unknown: 0, unmonitored: 2, maintenance: 0 });
assert.equal(await lookup(previewId), undefined);
await issue(previewId, 409, { ...ui, cookie: await login() });
await call(root + "/issue", "POST", { previewId, confirm: true, nodeUids: [a.uid] }, 400);
await call(root + "/issue", "POST", { previewId, confirm: false }, 400);
const attempts = await Promise.all([1, 2].map(() => request(root + "/issue", "POST", { previewId, confirm: true }, session)));
assert.deepEqual(attempts.map(r => r.status).sort(), [201, 409]);
const issued = attempts.find(r => r.status === 201);
assert.equal(issued.headers.get("cache-control"), "no-store");
const { key, id } = await issued.json();
assert.ok(/^dorack_summary_[\w-]{43}$/.test(key));
await issue(previewId, 409);
const saved = await lookup(id);
assert.deepEqual(saved.nodeUids, plan.nodeUids);
assert.ok(!Object.keys(saved).some(field => /hash|key|preview/i.test(field)));
assert.deepEqual(await call(root + "/" + id + "/preview"), summary);
await call("inventory", "GET", undefined, 401, { authorization: "Bearer " + key });
await call(root, "GET", undefined, 401, { ...session, authorization: "Bearer " + key });
// General keys are retired: none can be made, and an old one opens nothing.
assert.equal((await request("keys", "POST", { name: prefix, scope: "write" }, session)).status, 404);
const legacy = "Bearer dorack_key_" + randomUUID();
const bell = root + "/tls-notice";
await call(bell, "GET", undefined, 401, ui);
await call(bell, "GET", undefined, 401, { ...ui, authorization: "Bearer " + key });
await call(bell, "GET", undefined, 401, { ...ui, authorization: legacy });
await call(bell, "GET", undefined, 403, { ...session, origin: "https://example.com" });
await call(bell, "GET", undefined, 403, { cookie: session.cookie });
await preview(plan, 401, { ...ui, authorization: legacy });
const pending = await preview();
assert.equal(pending.overlap, true);
const soon = { ...plan, expiresAt: new Date(Date.now() + 2500).toISOString() };
const expiring = await issue((await preview(soon)).previewId);
const late = await preview(soon);
await new Promise(resolve => setTimeout(resolve, Math.max(0, Date.parse(soon.expiresAt) - Date.now() + 20)));
await issue(late.previewId, 409);
await call(root + "/" + expiring.id + "/preview", "GET", undefined, 409);
const other = await issue((await preview({ ...plan, nodeUids: [b.uid] })).previewId);
const apply = token => ({ token, ids: [a.id], children: "parent", detach: true });
await call("nodes/archive/apply", "POST", apply(before.token), 409);
const review = await impact();
assert.equal(review.affectedKeys, 1);
const archived = await call("nodes/archive/apply", "POST", apply(review.token));
const entry = { id: a.id, uid: a.uid, archivedAt: archived.archivedAt };
await call("nodes/archive/restore", "POST", entry);
assert.ok((await lookup(id)).suspendedAt);
await issue(pending.previewId, 409);
await call(root + "/" + id + "/preview", "GET", undefined, 409);
assert.equal((await lookup(other.id)).suspendedAt, null);
const revoked = await call(root + "/" + other.id, "DELETE");
assert.ok(revoked.revokedAt);
await call(root + "/" + other.id + "/preview", "GET", undefined, 409);
await call(root + "/" + other.id, "DELETE", undefined, 409);
const last = await call("nodes/archive/apply", "POST", apply((await impact()).token));
await call("nodes/archive/purge", "POST", { ...entry, archivedAt: last.archivedAt });
assert.notEqual((await create(a.id)).uid, a.uid);
await call(root + "/" + id + "/preview", "GET", undefined, 409);
console.log("ok: session, origin, immutable preview, parallel issue, scope isolation, archive, restore, purge and revoke");
