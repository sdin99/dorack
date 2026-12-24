// Run inside the disposable Compose app, never on an operator's inventory.
// POSTGRES_DB=node_archive_test, node scripts/test-node-archive.mjs
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

assert.equal(process.env.POSTGRES_DB, "node_archive_test");
const base = "http://127.0.0.1:3001/api/";
let cookie = "";
async function call(method, route, body, status = 200, headers = {}) {
  const res = await fetch(base + route, { method,
    headers: { cookie, "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  assert.equal(res.status, status, method + " " + route + " returned " + res.status);
  if (route === "auth/login") cookie = res.headers.get("set-cookie").split(";")[0];
  if (status !== 204) return res.json();
}
await call("POST", "auth/login", {
  username: process.env.DORACK_ADMIN_USERNAME, password: process.env.DORACK_ADMIN_PASSWORD,
});
const root = "archive-" + randomUUID();
const [a, b, c, d, renamed] = ["a", "b", "c", "d", "renamed"].map(s => root + "-" + s);
const create = (id, parentId, status = 201) => call("POST", "nodes", {
  id, parentId, name: id, type: "host", tags: ["example"], position: { x: 8, y: 9 },
}, status);
const patch = (id, data, status) => call("PATCH", "nodes/" + id, data, status);
const get = (id, status) => call("GET", "nodes/" + id, undefined, status);
const inventory = () => call("GET", "inventory");
const act = (action, body, status) => call("POST", "nodes/archive/" + action, body, status);
const preview = ids => act("preview", { ids });
const stored = async id => (await call("GET", "nodes/archive/list")).find(n => n.id === id);
const link = (sourceId, targetId, status = 201) => call("POST", "edges", { sourceId, targetId, type: "depends" }, status);

await create(a);
const old = await create(b, a);
await call("PATCH", "nodes/" + b, { id: renamed }, 412, { "If-Match": '"' + randomUUID() + '"' });
await act("purge", { id: b, uid: old.uid, archivedAt: new Date().toISOString() }, 409);
await create(c, b);
await create(d);
await create(root, "missing-parent", 400);
await patch(a, { parentId: c }, 400);
await patch(b, { uid: randomUUID() }, 400);
await patch(b, { archivedAt: null }, 400);
await patch(b, { id: a }, 409);
const inbound = await link(a, b);
const outbound = await link(b, d);
const keep = await link(c, d);
await patch(d, { meta: { softwareSettings: { postgresql: { edgeIds: [outbound.id, keep.id], memo: "keep" } } } });
await patch(b, { meta: { manual: { version: "1" }, softwareSettings: { redis: { edgeIds: [inbound.id] } } } });
const changed = await patch(b, { id: renamed, name: "Changed" });
assert.equal(changed.uid, old.uid);
assert.deepEqual(changed.position, old.position);
assert.deepEqual(changed.tags, old.tags);
assert.equal((await get(c)).parentId, renamed);
await get(b, 404);
const inv = await inventory();
assert.equal(inv.edges.find(e => e.id === inbound.id).targetId, renamed);
assert.equal(inv.edges.find(e => e.id === outbound.id).sourceId, renamed);
assert.deepEqual(changed.meta.softwareSettings.redis.edgeIds, [inbound.id]);

const stale = await preview([renamed]);
const book = await call("POST", "runbooks", {
  title: root, nodeRefs: [renamed], markdown: "[[node:" + renamed + "]]",
}, 201);
await patch(renamed, { id: b }, 409);
assert.equal((await patch(renamed, { name: "Display only" })).uid, old.uid);
await call("DELETE", "nodes/" + renamed, undefined, 409);
const confirm = { ids: [renamed], children: "parent", detach: true };
await act("apply", { ...confirm, token: stale.token }, 409);
const plan = await preview([renamed]);
assert.equal(plan.books.length, 1);
assert.equal(plan.children[0].destination.id, a);
assert.equal(plan.links.length, 2);
await act("apply", { ids: [renamed], token: plan.token, detach: true }, 409);
await act("apply", { ...confirm, token: plan.token, detach: false }, 409);
await act("apply", { ...confirm, token: plan.token });
await get(renamed, 404);
await create(renamed, null, 409);
await patch(renamed, { name: "hidden" }, 404);
await create(root, renamed, 400);
await link(a, renamed, 400);
assert.equal((await get(c)).parentId, a);
assert.deepEqual((await get(d)).meta.softwareSettings.postgresql, { edgeIds: [keep.id], memo: "keep" });
const archived = await stored(renamed);
assert.equal(archived.uid, old.uid);
await act("purge", archived, 409);
await act("restore", archived);
const restored = await get(renamed);
assert.equal(restored.uid, old.uid);
assert.equal(restored.parentId, null);
assert.deepEqual(restored.meta.softwareSettings.redis.edgeIds, []);
assert.equal(restored.meta.manual.version, "1");
await call("DELETE", "nodes/" + renamed);
await act("restore", archived, 409);
const again = await stored(renamed);
const reference = async (listed, mentioned) => assert.deepEqual((await stored(renamed)).references,
  [{ id: book.id, title: root, listed, mentioned }]);
assert.deepEqual(again.books, [root]);
await reference(true, true);
await call("PATCH", "runbooks/" + book.id, { nodeRefs: [] });
await act("purge", again, 409);
await reference(false, true);
await call("PATCH", "runbooks/" + book.id, { markdown: "[[" + renamed + "]]" });
await act("purge", again, 409);
await call("PATCH", "runbooks/" + book.id, { markdown: "[node](dorack-node:" + renamed + ")" });
await act("purge", again, 409);
await reference(false, true);
await call("PATCH", "runbooks/" + book.id, { markdown: "", nodeRefs: [renamed] });
await act("purge", again, 409);
await reference(true, false);
await call("DELETE", "runbooks/" + book.id, undefined, 204);
await act("purge", again);
assert.notEqual((await create(renamed)).uid, old.uid);
await call("DELETE", "nodes/" + renamed, undefined, 412, { "If-Match": '"' + old.uid + '"' });
await act("purge", again, 409);

const ids = [a, c, d, renamed];
const multi = await preview(ids);
await act("apply", { ids, token: multi.token, detach: true, children: "root" });
for (const id of ids) await act("purge", await stored(id));
console.log("ok: node identity, hierarchy, impact review, archive, restore, runbook guards, purge and ID reuse");
