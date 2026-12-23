// Run in the disposable Compose API container with POSTGRES_DB=node_retry_test.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "./dist/db/index.js";

assert.equal(process.env.POSTGRES_DB, "node_retry_test");
const sql = db.$client;
const base = "http://127.0.0.1:3001/api/";
let cookie;
const guard = n => '"' + n.uid + ":" + n.editVersion + '"';
async function call(method, path, body, expected = 200, key, tag) {
  const res = await fetch(base + path, { method, body: JSON.stringify(body),
    headers: { "content-type": "application/json", ...(cookie && {cookie}),
      ...(key && {"Idempotency-Key": key}), ...(tag && {"If-Match": tag}) } });
  if (path === "auth/login") cookie = res.headers.get("set-cookie").split(";")[0];
  assert.equal(res.status, expected, method + " " + path + " got " + res.status);
  if (expected === 500) return res.text();
  return res.json();
}
await call("POST", "auth/login", { username: process.env.DORACK_ADMIN_USERNAME, password: process.env.DORACK_ADMIN_PASSWORD });
const prefix = "retry-" + randomUUID();
const get = id => call("GET", "nodes/" + id);
const post = (path, body, key = randomUUID(), status = 200) => call("POST", "nodes/" + path, body, status, key);
const patch = (node, body, key = randomUUID(), status = 200) =>
  call("PATCH", "nodes/" + node.id, body, status, key, guard(node));
const make = (id, key) => call("POST", "nodes", { id, name: id, type: "host" }, 201, key);
const item = ({ id, uid, editVersion }, patch) => ({ id, uid, editVersion, patch });
const first = randomUUID();
const repeated = await Promise.all(Array.from({length: 5}, () => make(prefix, first)));
const a = repeated[0];
assert.ok(a.editVersion && repeated.every(n => n.uid === a.uid));
await call("POST", "nodes", { id: prefix+"-other", name: prefix, type: "vm" }, 409, first);
const b = await make(prefix+"-b", randomUUID());
const key = randomUUID();
const changed = await patch(a, {id: prefix+"-new", name: "Changed"}, key);
assert.equal((await patch(a, {name:"Changed", id:changed.id}, key)).uid, a.uid);
const inv = await call("GET","inventory");
assert.equal(inv.nodes.find(n => n.uid === a.uid).editVersion, changed.editVersion);
await sql`update inventory.nodes set status='ok', meta=meta || '{"observed":{"sample":1}}'::jsonb where id=${changed.id}`;
const updated = await patch(changed, { tags:["current"] });
assert.equal(updated.meta.observed.sample, 1);
await patch(changed, {tags:["stale"]}, randomUUID(), 412);
await patch(a, {id:changed.id,name:"Changed"},key,409);
await call("DELETE", "nodes/"+updated.id, undefined,412,randomUUID(),guard(changed));
const competing = await Promise.all(["one","two"].map(async name => {
  const r=await fetch(base+"nodes/"+b.id,{method:"PATCH", headers:{cookie,"content-type":"application/json","If-Match":guard(b)},body:JSON.stringify({name})});
  return r.status;
}));
assert.deepEqual(competing.sort(),[200,412]);
const currentB=await get(b.id);
const one=item(updated,{tags:["batch"]});
await post("batch",{items:[one,item(b,{tags:["batch"]})]},randomUUID(),412);
assert.deepEqual((await get(updated.id)).tags,["current"]);
await post("batch",{items:[item(updated,{parentId:b.id}),item(currentB,{parentId:updated.id})]}, randomUUID(),400);
assert.equal((await get(updated.id)).parentId,null);
const batch={items:[one,item(currentB,{tags:["batch"]})]};
const retry=randomUUID();
// Deliberately fail the second UPDATE after the first one succeeded.
await sql`alter table inventory.nodes add constraint retry_failure check (id not like 'retry-%-b' or tags::text not like '%batch%') not valid`;
try {
  await post("batch", batch, retry, 500);
  assert.deepEqual((await get(updated.id)).tags,["current"]);
  assert.equal((await sql`select key from inventory.node_writes where key=${retry}`).length,0);
} finally { await sql`alter table inventory.nodes drop constraint retry_failure`; }
const saved=await post("batch",batch,retry);
assert.deepEqual(saved.map(n=>n.tags),[["batch"],["batch"]]);
assert.deepEqual(await post("batch",batch,retry),saved);
const remove=randomUUID();
const undo=()=>call("DELETE","nodes/"+b.id,undefined,200,remove,guard(saved[1]));
const archived=await undo();
assert.equal((await undo()).archivedAt,archived.archivedAt);
const restore=randomUUID();
const redo=()=>post("archive/restore",{id:b.id,uid:b.uid,archivedAt:archived.archivedAt},restore);
assert.deepEqual(await redo(),await redo());
await undo();
assert.equal((await get(b.id)).uid,b.uid);
console.log("ok: concurrent retries, ID change replay, edit conflicts, collector isolation, transactional batch rollback, archive/restore replay");
await sql.end();
