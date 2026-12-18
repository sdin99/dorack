import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { createApiKey } from "../dist/lib/api-key.js";
import { sql, expected, uid, session, preview } from "./fixture.mjs";
import { inventory, guard } from "./client.mjs";

// Hold a specific lock until PostgreSQL confirms the HTTP request is waiting.
async function blocked(hold, request, change) {
  let pending;
  await sql.begin(async tx => {
    await hold(tx);
    pending = request();
    for (let i = 0; i < 200; i++) {
      const [row] = await sql`select count(*)::int as n from pg_stat_activity
        where datname=current_database() and wait_event_type='Lock'`;
      if (row.n) { await change(tx); return; }
      await sleep(10);
    }
    throw Error("Expected lock wait");
  });
  return pending;
}

export async function check({ request, stats }, size) {
  const view = preview(true);
  const patch = (node, key, tag) => request("/api/nodes/" + node.id,
    { "if-match": guard(node), "idempotency-key": key }, { tags: [tag] });
  async function denied(promise, status) {
    const res = await promise;
    assert.equal(res.status, status);
    assert.equal(typeof res.json.error, "string");
    assert(Object.keys(res.json).every(k => k === "error" || k === "scope"));
  }
  await denied(request(inventory, { cookie: "" }), 401);
  await denied(request(view, { origin: "https://example.com" }), 403);
  await denied(request(view, { cookie: await session(8001) }), 409);
  const read = await createApiKey("synthetic", "read");
  const bearer = { authorization: "Bearer " + read.key };
  await denied(request("/api/nodes/vm-0", bearer, { tags: ["denied"] }), 403);
  await denied(request(view, bearer), 403);
  const inv = (await request(inventory)).json;
  assert.equal(inv.nodes.length, size);
  assert.equal(inv.edges.length, size * 2);
  assert.equal(inv.archivedNodes.length, size / 10);
  assert.deepEqual(Object.keys(inv.archivedNodes[0]).sort(), ["archivedAt","id","name","type","uid"]);
  const find = i => inv.nodes.find(n => n.uid === uid(i));
  assert.equal(find(3).currentHealth.reason, "stale");
  assert.equal(find(6).currentHealth.extraFailures.length, 2);
  assert.equal(find(5).currentHealth.status, "maintenance");
  for (const small of [true,false]) {
    const res = await request(preview(small));
    assert.equal(res.headers["cache-control"], "no-store");
    assert.deepEqual(res.json, expected(small ? 8 : size));
  }
  const node = find(0), key = randomUUID();
  // Frozen SHA-256 vectors for the synthetic vm-0 document and session request.
  // Include non-ASCII, fractional position, absent manual and sorted nested keys.
  assert.equal(node.editVersion, "fe18586a11479dcee3053fda61ed10f81a5c3ab0ec96b05a2070d78a8caaa1dc");
  await sql`update inventory.nodes set meta=jsonb_set(meta,'{observed,sample}','1') where id='vm-0'`;
  const attempts = await Promise.all(Array.from({ length: 5 }, () => patch(node, key, "수정")));
  assert(attempts.every(r => r.status === 200 && r.json.editVersion === attempts[0].json.editVersion));
  assert.equal(attempts[0].json.meta.observed.sample, 1);
  assert.equal(attempts[0].json.editVersion, "137ac10cb2e2f5fd934d53f93889d7343d220d4ff0f03877bd8015344f4ebc1f");
  const [receipt] = await sql`select fingerprint from inventory.node_writes where key=${key}`;
  assert.equal(receipt.fingerprint, "e474366ee146be1212f98a2913f6b11061d13247f8f9fe03747cc667fa0b6e94");
  assert.equal((await stats()).events, 1);
  await denied(patch(node, key, "other"), 409);
  await denied(patch(node, randomUUID(), "old"), 412);
  const current = attempts[0].json;
  const concurrent = await Promise.all(["first","second"].map(t => patch(current, randomUUID(), t)));
  assert.deepEqual(concurrent.map(r => r.status).sort(), [200,412]);
  await denied(patch(node, key, "수정"), 409);
  assert.equal((await stats()).events, 2);

  // Force a receipt insert failure after the update. Neither may persist.
  const failed = randomUUID();
  await sql`alter table inventory.node_writes add constraint reject_lab check (false) not valid`;
  try { await denied(patch(find(1), failed, "rollback"), 500); }
  finally { await sql`alter table inventory.node_writes drop constraint reject_lab`; }
  assert.equal((await sql`select key from inventory.node_writes where key=${failed}`).length, 0);
  assert.deepEqual((await sql`select tags from inventory.nodes where id='vm-1'`)[0].tags, ["lab"]);
  assert.equal((await stats()).events, 2);
  assert.equal((await patch(find(1), failed, "rollback")).status, 200);
  assert.equal((await stats()).events, 3);

  // Inventory has already read nodes when it waits to read edges.
  const before = await blocked(tx => tx`lock table inventory.edges in access exclusive mode`,
    () => request(inventory), async tx => {
      await tx`delete from inventory.edges where source_id='vm-9' or target_id='vm-9'`;
      await tx`update inventory.nodes set archived_at=now() where id='vm-9'`;
    });
  assert.equal(before.json.nodes.length, size);
  assert.equal(before.json.edges.length, size*2);
  const after = (await request(inventory)).json;
  assert.equal(after.nodes.length, size - 1);
  assert.equal(after.edges.length, size * 2 - 4);
  await denied(request(preview(false)), 409);

  // The first key lookup precedes the shared node lock. Revoke before release.
  await denied(blocked(tx => tx`select id from inventory.nodes where id='vm-1' for update`,
    () => request(view), tx => tx`update auth.summary_keys set revoked_at=now() where id=${uid(9001)}`), 409);
  await sql`update auth.summary_keys set revoked_at=null, issued_at=now()-interval '2 days',
    expires_at=now()-interval '1 day' where id=${uid(9001)}`;
  await denied(request(view), 409);
  await sql`update auth.summary_keys set expires_at=now()+interval '1 day',
    node_uids=array[${uid(9999)}::uuid] where id=${uid(9001)}`;
  await denied(request(view), 409);
  await sql`alter table auth.summary_keys rename to lab_unavailable`;
  try { await denied(request(view), 503); }
  finally { await sql`alter table auth.lab_unavailable rename to summary_keys`; }
}
