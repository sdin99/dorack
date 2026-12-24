// Pipe to node --input-type=module in the disposable Compose API container.
// No operator data. The temporary constraint exercises a real transaction rollback.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db } from "./dist/db/index.js";

assert.equal(process.env.POSTGRES_DB, "node_retry_test");
const sql = db.$client;
const base = "http://127.0.0.1:3001/api/";
let cookie;
async function call(method, path, body, status = 200, key) {
  const res = await fetch(base + path, { method, body: JSON.stringify(body),
    headers: { "content-type": "application/json", ...(cookie && { cookie }),
      ...(key && { "Idempotency-Key": key }) } });
  assert.equal(res.status, status, method + " " + path + " got " + res.status + " expected " + status);
  if (path === "auth/login") cookie = res.headers.get("set-cookie").split(";")[0];
  return status === 500 ? res.text() : res.json();
}
await call("POST", "auth/login", { username: process.env.DORACK_ADMIN_USERNAME, password: process.env.DORACK_ADMIN_PASSWORD });
const prefix = "history-" + randomUUID();
const create = (id, parentId = null, meta = {}) => call("POST","nodes",{ id, name:id, type:"host", parentId, meta },201);
const get = id => call("GET","nodes/"+id);
const patch = (id,meta) => call("PATCH","nodes/"+id,{meta});
const order = async n => (await get(n.id)).meta.orderIdx;
const change = async (plan, prior, node, status = 200, key = randomUUID()) => {
  await call("POST","topology/changes",{ plan, prior, node }, status, key);
  return key;
};
const parent = await create(prefix);
const a = await create(prefix+"-a", parent.id, { orderIdx: 35 });
const b = await create(prefix+"-b", parent.id);
const id = prefix+"-copy";
const append = { kind:"append", id, parentId:parent.id, parentUid:parent.uid,
  siblings: [{uid:a.uid,order:35},{uid:b.uid,order:null}] };
const node = {id,name:"Copy",parentId:parent.id,type:"vm",tags:["keep"],meta:{manual:{version:"1"}}};
await change({...append,parentUid:randomUUID()},undefined,node,409);
const initial=randomUUID();
await sql`alter table inventory.nodes add constraint reject_copy check (id not like 'history-%-copy') not valid`;
try {
  await change(append,undefined,node,500,initial);
  assert.equal(await order(a),35);
  assert.equal(await order(b),undefined);
} finally { await sql`alter table inventory.nodes drop constraint reject_copy`; }
await Promise.all([1,2,3].map(()=>change(append,undefined,node,200,initial)));
const copy=await get(id);
assert.deepEqual(await Promise.all([a,b,copy].map(order)),[1000,2000,3000]);
await patch(a.id,{orderIdx:4000});
await change(append,initial,undefined,409);
assert.equal(await order(b),2000);
await patch(a.id,{orderIdx:1000, manual:{owner:"preserve"}});
const extra=await call("POST","edges",{sourceId:id,targetId:b.id,type:"depends"},201);
await change(append,initial,undefined,409);
await call("DELETE","edges/"+extra.id);
const remove = await change(append,initial);
await call("GET","nodes/"+id,undefined,404);
assert.deepEqual(await Promise.all([a,b].map(order)),[35,undefined]);
assert.equal((await get(a.id)).meta.manual.owner,"preserve");
await change(append,initial,undefined,409);
await change({...append, siblings:[...append.siblings].reverse()},remove,undefined,409);
const restore=await change(append,remove);
const back=await get(id);
assert.equal(back.parentId,parent.id);
assert.equal(back.uid,copy.uid);
assert.deepEqual(back.tags,copy.tags);
assert.deepEqual(await Promise.all([a,b,copy].map(order)),[1000,2000,3000]);
assert.equal((await get(id)).meta.manual.version,"1");
assert.ok(restore);
console.log("ok: append rollback, concurrent retry, guarded sibling order, child UUID, parent and metadata");

// A copy brings no address of the original. Only a new MCP server has one.
const program="custom-"+"c".repeat(32), url="https://mcp.example.com/mcp";
const custom=mcp=>({name:"Docs",version:"",icon:mcp?"plug":"code",...(mcp&&{mcp:{transport:"http"}})});
const fresh=[a,b,copy].map((n,i)=>({uid:n.uid,order:(i+1)*1000}));
const beside=(name,profile)=>[{...append,id:id+name,siblings:fresh},undefined,
  {...node,id:id+name,meta:{software:[program],softwareSettings:{[program]:profile}}}];
await change(...beside("-http",{custom:custom(),endpoint:{type:"http",url}}),400);
await change(...beside("-link",{custom:custom(true),edgeIds:[randomUUID()]}),400);
const mcpPlan=beside("-mcp",{custom:custom(true),endpoint:{type:"mcp",url}});
const made=await change(...mcpPlan);
assert.equal((await get(id+"-mcp")).meta.softwareSettings[program].endpoint.url,url);
assert.equal((await get(id+"-mcp")).meta.softwareProbes,undefined);
await change(mcpPlan[0],made);
console.log("ok: only a new MCP server brings an address");

const pair={sourceId:a.id,targetId:b.id};
const endpoints={kind:"edge",...pair,sourceUid:a.uid,targetUid:b.uid};
const before = ({id,createdAt,type,meta}) => ({id,createdAt,type,meta});
const find = async id => (await call("GET","edges")).find(e=>e.id===id);
const newEdge={...endpoints,before:null,after:{type:"depends",meta:{note:"history-meta-test"}},bindings:{}};
const added=await change(newEdge);
const original=(await call("GET","edges")).find(e=>e.sourceId===a.id&&e.targetId===b.id);
const gone=await change(newEdge,added);
assert.equal(await find(original.id),undefined);
const returned=await change(newEdge,gone);
assert.deepEqual(await find(original.id),original);
const keep=await call("POST","edges",{...pair,type:"routes"},201);
const tail=await call("POST","edges",{...pair,type:"mounts"},201);
const bindings={postgresql:[keep.id,original.id,tail.id],redis:[original.id]};
const settings={
  postgresql:{edgeIds:bindings.postgresql,memo:"unchanged"},redis:{edgeIds:bindings.redis},
  other:{edgeIds:[keep.id]},
};
await patch(b.id,{softwareSettings:settings});
const profiles=async()=> (await get(b.id)).meta.softwareSettings;
await change(newEdge,returned,undefined,409);
const retype={...endpoints,before:before(original),after:{type:"runs_on",meta:original.meta},bindings};
const edited=await change(retype);
assert.equal((await find(original.id)).type,"runs_on");
assert.deepEqual(await profiles(),settings);
await change(retype,edited);
assert.deepEqual(await find(original.id),original);
const del={...retype,after:null};
await change({...del,sourceUid:randomUUID()},undefined,undefined,409);
await change({...del,bindings:{}},undefined,undefined,409);
const deleted=await change(del);
assert.equal(await find(original.id),undefined);
const detached=await profiles();
assert.deepEqual(detached.postgresql.edgeIds,[keep.id,tail.id]);
assert.deepEqual(detached.redis.edgeIds,[]);
await change({...del,before:{...del.before,type:"routes"}},deleted,undefined,409);
await patch(b.id,{softwareSettings:{postgresql:{edgeIds:[keep.id]}}});
await change(del,deleted,undefined,409);
assert.equal(await find(original.id),undefined);
await patch(b.id,{softwareSettings:{postgresql:{...detached.postgresql,memo:"new note"}}});
const duplicate=await call("POST","edges",{...pair,type:"depends"},201);
await change(del,deleted,undefined,409);
assert.deepEqual(await find(duplicate.id),duplicate);
await call("DELETE","edges/"+duplicate.id);
const retry=randomUUID();
await sql`alter table inventory.nodes add constraint reject_membership check (id not like 'history-%-b') not valid`;
try {
  await change(del,deleted,undefined,500,retry);
  assert.equal(await find(original.id),undefined);
  assert.deepEqual((await profiles()).redis.edgeIds,[]);
} finally { await sql`alter table inventory.nodes drop constraint reject_membership`; }
await Promise.all([1,2,3].map(()=>change(del,deleted,undefined,200,retry)));
assert.deepEqual(await find(original.id),original);
settings.postgresql.memo="new note";
assert.deepEqual(await profiles(),settings);
const redo=await change(del,retry);
assert.equal(await find(original.id),undefined);
assert.deepEqual((await profiles()).postgresql.edgeIds,[keep.id,tail.id]);
const final=await change(del,redo);
assert.deepEqual(await profiles(),settings);
await sql`update inventory.node_writes set created_at=now() - interval '25 hours' where key=${final}`;
await change(del,final,undefined,409);
assert.deepEqual(await find(original.id),original);
assert.deepEqual(await profiles(),settings);
const receipts=await sql`select result from inventory.node_writes where key in (${added},${redo},${restore},${final})`;
assert.equal(receipts.length,4);
assert.ok(!JSON.stringify(receipts).includes("history-meta-test"));
console.log("ok: create/retype/delete replay, stale IDs and assignments, edge/profile rollback, binding order and independent edits");
// A change owns its endpoints and ordered memberships, not the rest of each profile.
const c = await create(prefix+"-c", null, {software:["postgresql","redis"],
  softwareSettings:{postgresql:{memo:"preserve"}}});
const newTarget = {sourceId:a.id,sourceUid:a.uid,targetId:c.id,targetUid:c.uid};
const move = {...retype,after:{type:"depends",meta:original.meta},
  next:{...newTarget,software:{postgresql:null,redis:false}}};
const cProfiles = async () => (await get(c.id)).meta.softwareSettings;
await change({...move,next:{...move.next,software:{unknown:false}}},undefined,undefined,409);
await change({...move,next:{...move.next,software:{redis:[keep.id]}}},undefined,undefined,409);
await change({...move,next:{...move.next,targetUid:randomUUID()}},undefined,undefined,409);
await change({...move,next:{...move.next,targetId:a.id}},undefined,undefined,400);
await change({...move,next:{...move.next,software:{redis:"invalid"}}},undefined,undefined,400);
assert.deepEqual(await find(original.id),original);
assert.deepEqual(await profiles(),settings);
await sql`alter table inventory.nodes add constraint reject_move check (id not like 'history-%-c') not valid`;
try {
  await change(move,undefined,undefined,500);
  assert.deepEqual(await find(original.id),original);
  assert.deepEqual(await profiles(),settings);
} finally { await sql`alter table inventory.nodes drop constraint reject_move`; }
const key = randomUUID();
await Promise.all([1,2].map(()=>change(move,undefined,undefined,200,key)));
assert.deepEqual(await find(original.id),{...original,targetId:c.id});
assert.deepEqual((await profiles()).postgresql.edgeIds,[keep.id,tail.id]);
assert.deepEqual((await profiles()).redis.edgeIds,[]);
const lists={postgresql:{edgeIds:[original.id],memo:"preserve"},redis:{edgeIds:[original.id]}};
assert.deepEqual(await cProfiles(),lists);
await patch(c.id,{softwareSettings:{redis:{edgeIds:[]}}});
await change(move,key,undefined,409);
assert.equal((await find(original.id)).targetId,c.id);
await patch(c.id,{softwareSettings:{redis:lists.redis}});
const reverted = await change(move,key);
assert.deepEqual(await find(original.id),original);
assert.deepEqual(await profiles(),settings);
assert.deepEqual(await cProfiles(),{postgresql:{memo:"preserve"}});
const moved = await change(move,reverted);
assert.deepEqual(await cProfiles(),lists);
await change(move,moved);

const reverse = {...move,next:{sourceId:b.id,targetId:a.id,sourceUid:b.uid,targetUid:a.uid,software:{}}};
const backwards=await change(reverse);
assert.deepEqual(await find(original.id),{...original,sourceId:b.id,targetId:a.id});
assert.deepEqual((await profiles()).redis.edgeIds,[]);
await change(reverse,backwards);
assert.deepEqual(await profiles(),settings);
const select = {...move,next:{...endpoints,software:{postgresql:bindings.postgresql}}};
const selected = await change(select);
assert.deepEqual((await profiles()).redis.edgeIds,[]);
assert.deepEqual((await profiles()).postgresql,settings.postgresql);
await change(select,selected);
assert.deepEqual(await profiles(),settings);
const createBound = {...newEdge,...newTarget,next:move.next};
const created = await change(createBound);
const bound = (await cProfiles()).redis.edgeIds[0];
assert.equal((await find(bound)).targetId,c.id);
await change(createBound,undefined,undefined,409);
const removed = await change(createBound,created);
assert.equal(await find(bound),undefined);
assert.deepEqual(await cProfiles(),{postgresql:{memo:"preserve"}});
await change(createBound,removed);
assert.deepEqual((await cProfiles()).postgresql.edgeIds,[bound]);
const clean = await create(prefix+"-empty", null, {software:["redis"]});
const emptyTarget = {...newTarget,targetId:clean.id,targetUid:clean.uid};
const first = {...newEdge,...emptyTarget,next:{...emptyTarget,software:{redis:false}}};
const firstKey = await change(first);
assert.equal((await get(clean.id)).meta.softwareSettings.redis.edgeIds.length,1);
await change(first, firstKey);
const cleared = await get(clean.id);
assert.equal(cleared.meta.softwareSettings, undefined);
assert.equal(cleared.editVersion, clean.editVersion);
console.log("ok: reverse, retarget, multi-assign, exact order, stale plans, rollback and bound creation replay");
await sql.end();
