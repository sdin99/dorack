// Both HTTP servers below share one throwaway database and synthetic session.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createApiKey } from "../dist/lib/api-key.js";
import { check } from "./contract.mjs";
import { withServer, inventory, guard } from "./client.mjs";
import { expected, preview, reset, sql, uid } from "./fixture.mjs";

const path = "/api/nodes/vm-0";
function ordered(view) {
  for (const key of ["nodes", "edges", "archivedNodes"]) {
    view[key].sort((a, b) => a.id.localeCompare(b.id));
  }
  return view;
}
async function same(pair, route, status, headers, body) {
  const [a,b] = await Promise.all(pair.map(c => c.request(route, headers, body)));
  for (const res of [a,b]) assert.equal(res.status, status, route);
  assert.equal(a.headers["cache-control"], b.headers["cache-control"]);
  if (route === inventory && status === 200) { ordered(a.json); ordered(b.json); }
  assert.deepEqual(a.json, b.json, route);
  return a.json;
}
async function counts(pair) {
  return Promise.all(pair.map(async c => (await c.stats()).events));
}
function edit(c, node, key, tag) {
  return c.request(path, { "if-match": guard(node), "idempotency-key": key }, { tags: [tag] });
}
async function compareLive(ts, rust, size, report) {
  const pair = [ts, rust];
  const snapshot = async () => (await same(pair, inventory, 200)).nodes.find(n => n.id === "vm-0");
  // JSONB ordering differs from ECMAScript object order. Cover integer keys,
  // UTF-16 ordering, exponent notation and a present manual bag.
  const bag = { manual: { "10": "ten", "2": "two", "😀": "x", "한": "y", "\ue001": "z" },
    dimensions: [0.0000001, 1.5, 0.000001] };
  await sql`update inventory.nodes set meta=meta || ${sql.json(bag)}::jsonb where id='vm-0'`;
  let node = await snapshot();
  assert.deepEqual(await same(pair, preview(true), 200), expected(8));
  assert.deepEqual(await same(pair, preview(false), 200), expected(size));
  await same(pair, inventory, 401, { cookie: "" });
  await same(pair, preview(true), 403, { "sec-fetch-site": "cross-site" });
  await same(pair, preview(true), 403, { "x-dorack-ui": "wrong" });
  await same(pair, preview(false), 403, { origin: "https://example.com" });
  await same(pair, preview(true).replace(uid(9001),uid(9998)), 409);
  await same(pair, path, 400, {}, { tags: ["invalid", 3] });
  await same(pair, path, 400, { "idempotency-key": "invalid" }, { tags: [] });
  const read = await createApiKey("cross-read", "read");
  const auth = { authorization: "Bearer " + read.key };
  await same(pair, path, 403, auth, { tags: [] });
  await same(pair, preview(true), 403, auth);
  await same(pair, inventory, 200, auth);
  report({ size, responses: "matched" });

  // Treat the first response as lost. Replay through the other implementation.
  // No second write, new timestamp, receipt or notification is allowed.
  for (const [writer, reader, tag] of [[ts,rust,"첫 수정"], [rust,ts,"복구 🦀"]]) {
    const key = randomUUID();
    const saved = await edit(writer, node, key, tag);
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.json.tags, [tag]);
    const afterWrite = await counts(pair);
    const replay = await edit(reader, node, key, tag);
    assert.equal(replay.status, 200);
    assert.deepEqual(replay.json, saved.json);
    assert.deepEqual(await counts(pair), afterWrite);
    assert.deepEqual(await snapshot(), saved.json);
    await same(pair, path, 409, { "if-match": guard(node), "idempotency-key": key }, { tags: ["changed"] });
    await same(pair, path, 412, { "if-match": guard(node) }, { tags: ["stale"] });
    node = saved.json;
  }
  assert.deepEqual(await counts(pair), [1,1]);
  const key = randomUUID();
  const repeated = await Promise.all(pair.map(c => edit(c, node, key, "joined")));
  assert.deepEqual(repeated.map(r => r.status), [200,200]);
  assert.deepEqual(repeated[0].json, repeated[1].json);
  assert.equal((await sql`select key from inventory.node_writes where key=${key}`).length, 1);
  assert.equal((await counts(pair)).reduce((a,b) => a+b), 3);
  const current = repeated[0].json;
  const race = await Promise.all(pair.map((c,i) => edit(c, current, randomUUID(), "winner-" + i)));
  assert.deepEqual(race.map(r => r.status).sort(), [200,412]);
  assert.deepEqual(await snapshot(), race.find(r => r.status === 200).json);
  await same(pair, path, 409, { "if-match": guard(node), "idempotency-key": key }, { tags: ["joined"] });
  assert.equal((await counts(pair)).reduce((a,b) => a+b), 4);
  assert.equal((await sql`select count(*)::int as n from inventory.node_writes`)[0].n, 4);
  report({ size, replay: "both directions", concurrent: "deduplicated", conflicts: "matched" });

  // Fail the first transaction after UPDATE, then let the other server retry.
  for (const [failed, recovery, tag] of [[ts,rust,"recovered-1"], [rust,ts,"recovered-2"]]) {
    const before = await snapshot();
    const attempt = randomUUID();
    const events = await counts(pair);
    await sql`alter table inventory.node_writes add constraint reject_cross check (false) not valid`;
    try {
      const error = await edit(failed, before, attempt, tag);
      assert.equal(error.status, 500);
      assert.deepEqual(error.json, { error: "unavailable" });
    } finally {
      await sql`alter table inventory.node_writes drop constraint reject_cross`;
    }
    assert.deepEqual(await counts(pair), events);
    assert.deepEqual(await snapshot(), before);
    assert.equal((await sql`select key from inventory.node_writes where key=${attempt}`).length, 0);
    const saved = await edit(recovery, before, attempt, tag);
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.json.tags, [tag]);

    // The newest sample must survive a replay, without a second change event.
    await sql`update inventory.nodes set meta=jsonb_set(meta,'{observed,sample}',
      to_jsonb(${tag}::text)) where id='vm-0'`;
    const again = await edit(failed, before, attempt, tag);
    assert.equal(again.status, 200);
    assert.equal(again.json.meta.observed.sample, tag);
    assert.equal(again.json.editVersion, saved.json.editVersion);
    assert.deepEqual(again.json, await snapshot());
    assert.deepEqual(await counts(pair), events.map((n,i) => n + Number(pair[i] === recovery)));
  }
  const write = await createApiKey("cross-write", "write");
  const before = await snapshot();
  const headers = { authorization: "Bearer " + write.key, "if-match": guard(before),
    "idempotency-key": randomUUID() };
  const body = { tags: ["key-edit"] };
  const result = await same(pair, path, 200, headers, body);
  assert.deepEqual(result.tags, body.tags);
  const { authorization, ...sessionHeaders } = headers;
  await same(pair, path, 409, sessionHeaders, body);
  assert.equal((await counts(pair)).reduce((a,b) => a+b), 7);
  assert.equal((await sql`select count(*)::int as n from inventory.node_writes`)[0].n, 7);
  await sql`update auth.summary_keys set revoked_at=now() where id=${uid(9001)}`;
  await same(pair, preview(true), 409);
  await sql`update auth.sessions set expires_at=now()-interval '1 day'`;
  await same(pair, inventory, 401);
  await same(pair, preview(false), 401);
  await same(pair, path, 401, {}, { tags: ["expired"] });
  report({ size, recovery: "both directions", observation: "preserved", actor: "isolated" });
}

export async function compare(size, report) {
  for (const name of ["typescript","rust"]) {
    await withServer(await reset(size), c => check(c, size), name);
    report({ size, implementation: name, contract: "passed" });
  }
  const cookie = await reset(size);
  await withServer(cookie, ts => withServer(cookie, rust => compareLive(ts, rust, size, report), "rust"));
}
