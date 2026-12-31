// Integration checks against a migrated, disposable Postgres database.
// Set POSTGRES_DB=edge_integrity_test and the usual POSTGRES_* variables,
// build the API, then run: node scripts/test-edge-integrity.mjs
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db, schema } from "../api/dist/db/index.js";
import { nodesRoutes as nodesOnly } from "../api/dist/routes/nodes.js";
import { edgesRoutes as edgesOnly } from "../api/dist/routes/edges.js";
import { Hono } from "../api/node_modules/hono/dist/index.js";

assert.equal(process.env.POSTGRES_DB, "edge_integrity_test", "use a scratch database");
const prefix = "edge-test-" + randomUUID();
// As behind the sign-in.
const signedIn = routes => new Hono().use("*", (c, go) => { c.set("user", { id: randomUUID(), username: prefix, role: "admin" }); return go(); }).route("/", routes);
const nodesRoutes = signedIn(nodesOnly), edgesRoutes = signedIn(edgesOnly);
const [client, other, dbNode, next] = ["a", "b", "db", "next"].map(s => prefix + "-" + s);

async function request(router, path, method, data, status = 200) {
  const response = await router.request(path, {
    method, headers: { "content-type": "application/json" }, body: JSON.stringify(data),
  });
  const text = await response.text();
  assert.equal(response.status, status, `${method} ${path} returned ${response.status}: ${text}`);
  return JSON.parse(text);
}
const add = (sourceId, targetId, type = "depends", status = 201) =>
  request(edgesRoutes, "/", "POST", { sourceId, targetId, type }, status);
const edit = (id, patch, status) => request(edgesRoutes, "/" + id, "PATCH", patch, status);
const remove = (id, status) => request(edgesRoutes, "/" + id, "DELETE", undefined, status);
const read = async id => (await request(nodesRoutes, "/" + id, "GET")).meta;
const edge = async id => (await request(edgesRoutes, "/", "GET")).find(e => e.id === id);
const save = (id, meta, status) => request(nodesRoutes, "/" + id, "PATCH", { meta }, status);
const bind = (id, edgeIds, status) =>
  save(id, { softwareSettings: { postgresql: { edgeIds } } }, status);

// Inject a failure on the node write, after the relationship write. The
// transaction, route, rollback and reads all use the real database.
async function failCleanup(operation) {
  const original = db.transaction;
  const failure = new Error("simulated settings write failure");
  db.transaction = callback => original.call(db, tx => {
    const update = tx.update.bind(tx);
    tx.update = table => {
      if (table === schema.nodes) throw failure;
      return update(table);
    };
    return callback(tx);
  });
  edgesRoutes.onError((err, c) => {
    if (err !== failure) throw err;
    return c.json({ failure: true }, 500);
  });
  try {
    assert.deepEqual(await operation(), { failure: true });
  } finally {
    db.transaction = original;
  }
}

try {
  for (const id of [client, other, dbNode, next]) {
    await request(nodesRoutes, "/", "POST", { id, name: id, type: "host" }, 201);
  }
  await add(client, client, "depends", 400);
  await add(client, prefix, "depends", 400);
  await add(prefix, dbNode, "depends", 400);
  const first = await add(client, dbNode);
  const keep = await add(other, dbNode);
  assert.equal((await add(client, dbNode, "depends", 409)).id, first.id);
  await edit(first.id, { targetId: client }, 400);
  await edit(first.id, { sourceId: dbNode }, 400);
  await edit(first.id, { targetId: prefix }, 400);
  await edit(first.id, { sourceId: prefix }, 400);
  assert.equal((await edit(first.id, { sourceId: other }, 409)).id, keep.id);
  const parallel = await add(client, dbNode, "routes");
  await edit(first.id, { type: "routes" }, 409);
  assert.deepEqual(await edge(first.id), first);
  await remove(parallel.id);
  await edit(randomUUID(), { type: "routes" }, 404);
  await remove("bad-id", 400);

  const settings = ids => ({
    postgresql: { edgeIds: [...ids, keep.id], memo: "keep", fieldModes: { pgVersion: "manual" } },
    redis: { edgeIds: ids, memo: "also keep" },
    nginx: { edgeIds: [keep.id], memo: "untouched" },
  });
  const saved = await save(dbNode, {
    manual: { pgVersion: "16.4" }, software: ["postgresql", "redis", "nginx"],
    softwareSettings: settings([first.id]),
  });
  // Simulate pre-validation data, including a wrong-node reference and a
  // collector-owned reading. Only references to this edge should disappear.
  const legacy = { softwareSettings: { redis: { edgeIds: [first.id], memo: "legacy" } },
    observed: { health: { status: "ok" } } };
  await db.$client`update inventory.nodes set meta = ${JSON.stringify(legacy)}::jsonb where id = ${client}`;
  const expected = { ...saved.meta, softwareSettings: settings([]) };
  await edit(first.id, { type: "routes", meta: { label: "retain binding" } });
  assert.deepEqual(await read(dbNode), saved.meta);
  const before = await edge(first.id);
  await failCleanup(() => remove(first.id, 500));
  await failCleanup(() => edit(first.id, { targetId: next }, 500));
  assert.deepEqual(await edge(first.id), before);
  assert.deepEqual(await read(dbNode), saved.meta);
  assert.deepEqual(await read(client), legacy);
  await remove(first.id);
  await remove(first.id, 404);
  assert.equal(await edge(first.id), undefined);
  assert.deepEqual(await edge(keep.id), keep);
  assert.deepEqual(await read(dbNode), expected);
  legacy.softwareSettings.redis.edgeIds = [];
  assert.deepEqual(await read(client), legacy);
  await save(dbNode, saved.meta, 400); // stale draft
  await bind(other, [keep.id], 400); // outgoing
  await bind(dbNode, [randomUUID()], 400);
  assert.deepEqual(await read(dbNode), expected);

  for (const patch of [
    { targetId: next }, { sourceId: dbNode, targetId: client },
    { sourceId: next }, { type: "contains" },
  ]) {
    const link = await add(client, dbNode);
    await save(dbNode, { softwareSettings: settings([link.id]) });
    await edit(link.id, patch);
    assert.deepEqual(await read(dbNode), expected);
    if (patch.type === "contains") await bind(dbNode, [link.id], 400);
    await remove(link.id);
  }
  assert.deepEqual(await read(next), {});
  const results = await Promise.all(Array.from({ length: 6 }, () =>
    edgesRoutes.request("/", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ sourceId: client, targetId: dbNode, type: "depends" }) })));
  assert.deepEqual(results.map(r => r.status).sort(), [201, 409, 409, 409, 409, 409]);
  const created = await results.find(r => r.status === 201).json();
  await bind(dbNode, [created.id, keep.id]);
  await Promise.all([remove(created.id), save(dbNode, { manual: { extra: "retained" } })]);
  const final = await read(dbNode);
  assert.deepEqual(final.softwareSettings.postgresql.edgeIds, [keep.id]);
  assert.equal(final.manual.extra, "retained");
  const race = await add(client, dbNode);
  const [draft] = await Promise.all([
    nodesRoutes.request("/" + dbNode, {
      method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ meta: { softwareSettings: settings([race.id]) } }),
    }),
    remove(race.id),
  ]);
  assert.ok([200, 400].includes(draft.status));
  assert.deepEqual((await read(dbNode)).softwareSettings.postgresql.edgeIds, [keep.id]);
  console.log("ok: edge validation, rollback, selective cleanup, stale settings and concurrent writes");
} finally {
  // Only touch this run's fixtures, never reset the inventory.
  await db.$client`delete from inventory.edges where source_id like ${prefix + "-%"}`;
  await db.$client`delete from inventory.nodes where id like ${prefix + "-%"}`;
  await db.$client.end();
}
