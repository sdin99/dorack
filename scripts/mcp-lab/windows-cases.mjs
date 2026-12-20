// Fixed expectations shared by the two lab coordinators. Never exposed
// through a device request. Each row runs against a new empty database.
import assert from "node:assert/strict";

const post="POST 204", get="GET 204", pending="GET 202", unavailable="POST 503";
const trials=new Map([
  ["normal",       {before:[post]}],
  ["lost",         {before:[post],after:[get],fault:"hold-commit",hold:true}],
  ["rollback",     {before:[unavailable],after:[pending,post],fault:"hold-rollback",hold:true}],
  ["live-lost",    {before:[post,get],fault:"lost"}],
  ["unknown",      {before:[post,"GET 503"],after:[get],fault:"transient"}],
  ["before-publish",{before:[post],after:[get]}],
  ["after-publish", {before:[post]}],
  ["stored",       {before:[],after:[pending,post]}],
  ["spent",        {before:[unavailable,pending],after:[pending,pending,pending],fault:"rollback",blocked:true}],
  ["retry-lost",   {before:[unavailable,pending,post,get],fault:"retry-lost"}],
  ["expired",      {before:["POST 403"],fault:"before",blocked:true}],
  ["audit",        {before:[unavailable,pending,unavailable,pending],blocked:true}],
  ["restore",      {before:[post],after:[get]}],
  ["revoked",      {before:[post],after:["GET 403"],blocked:true}],
  ["suspended",    {before:[post],after:["GET 403"],blocked:true}],
]);
export function trial(name){
  assert(trials.has(name));
  const t={after:[],fault:"none",...trials.get(name)};
  const trace=[...t.before,...t.after];
  const summary=t.blocked?"blocked, no session or read":"one session and authorized read";
  return {...t,name,trace,summary:"ok: Windows "+name+" "+trace.join(", ")+"; "+summary};
}

export function observe(t,ctx,admin,until,actor){
  const linked=t.before.includes(post);
  async function checkLink(expected,final=false){
    const jobs=await admin`SELECT connection_id FROM enrollment.jobs WHERE request_id=${ctx.id}`;
    const rows=await admin`SELECT * FROM auth.mcp_connections`;
    const audit=await admin`SELECT subject,actor FROM enrollment.audit WHERE event='activated'`;
    assert.equal(jobs.length,1);
    assert.equal(rows.length,Number(expected));
    assert.equal(audit.length,Number(expected));
    const g=rows[0];
    assert.equal(jobs[0].connection_id,g?.id??null);
    if(!expected)return;
    assert.equal(audit[0].subject,ctx.id);
    assert.equal(audit[0].actor,actor);
    assert.equal(g.issuer_id,actor);
    assert.equal(g.peer_hash,ctx.v.peer);
    assert.equal(g.leaf_hash,ctx.entry.leaf);
    assert.equal(g.scope,"status.summary.read");
    assert.equal(g.policy_version,1);
    assert.deepEqual(g.node_uids,ctx.v.ids);
    assert.equal(g.expires_at.getTime(),ctx.v.expires);
    assert.equal(!!g.revoked_at,final && t.name==="revoked");
    assert.equal(!!g.suspended_at,final && t.name==="suspended");
    ctx.originalLink??=g.id;
    assert.equal(g.id,ctx.originalLink);
  }
  async function idle(){
    assert.equal((await admin`SELECT 1 FROM auth.mcp_sessions`).length,0);
    assert.equal((await admin`SELECT 1 FROM auth.mcp_reads`).length,0);
  }
  return {
    async beforePreview(_uid,id){
      // Shorten the real deadline before binding it into the approval proof.
      if(t.name==="expired")await admin`UPDATE enrollment.requests
        SET deadline=clock_timestamp()+interval '4 seconds' WHERE id=${id}`;
    },
    async onCollect(){
      if(t.name==="audit")await admin`ALTER TABLE enrollment.audit ADD CONSTRAINT no_completion
        CHECK(event<>'activated') NOT VALID`;
    },
    async onDecision(){
      if(t.name==="expired"){
        await until(async()=> (await admin`SELECT 1 FROM enrollment.requests
          WHERE id=${ctx.id} AND deadline<=clock_timestamp()`).length);
      }else await checkLink(true);
    },
    async onBarrier(){
      assert(t.hold);
      await until(()=>ctx.held);
      await checkLink(linked);
      await idle();
      assert.deepEqual(ctx.trace,t.before);
      assert(!ctx["held-closed"]);
    },
    async onRestart(){
      if(t.hold)await until(()=>ctx["held-closed"]);
      assert.deepEqual(ctx.trace,t.before);
      await idle();
      await checkLink(linked);
      if(t.name==="revoked")await admin`UPDATE auth.mcp_connections SET revoked_at=clock_timestamp() WHERE id=${ctx.originalLink}`;
      if(t.name==="suspended")await admin`UPDATE auth.mcp_connections SET suspended_at=clock_timestamp() WHERE id=${ctx.originalLink}`;
    },
    async finish(){
      assert.deepEqual(ctx.trace,t.trace);
      assert.deepEqual(ctx.codes,t.name==="audit"?["23514","23514"]:[]);
      await checkLink(t.trace.includes(post),true);
      if(t.blocked)await idle();
      else {
        assert.equal((await admin`SELECT 1 FROM auth.mcp_sessions`).length,1);
        assert.equal((await admin`SELECT 1 FROM auth.mcp_reads`).length,1);
      }
    }
  };
}
