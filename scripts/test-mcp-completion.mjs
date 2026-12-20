// Isolated 05-A4-2c-2. Privileged fixtures stay outside listener processes.
import assert from "node:assert/strict";
import {fork} from "node:child_process";
import {request} from "node:https";
import {randomBytes,X509Certificate} from "node:crypto";
import {once} from "node:events";
import postgres from "postgres";
import {challenge,collect} from "./pickup.mjs";
import {enqueue,acceptResult} from "./issuance.mjs";

const random=()=>randomBytes(32).toString("hex");
const failure=e=>(e.cause?.code??e.code)==="42501";
export async function start(config,ctx,after) {
  const child=fork("/app/completion.mjs",[],{
    env:{MCP_COMPLETION_TEST:"1"},stdio:["ignore","pipe","pipe","ipc"]});
  let output=0;
  for(const stream of [child.stdout,child.stderr]) stream.on("data",buf=>output+=buf.length);
  const exit=once(child,"exit");
  const ready=once(child,"message");
  child.send(config);
  const [{port}]=await Promise.race([ready,exit.then(()=>{throw Error("No listener");})]);
  assert(port>0);
  child.on("message",async msg=>{
    if(msg==="committed" || msg==="before"){
      try { await after?.(ctx); }
      catch(e){ctx.error??=e;}
      finally { if(child.connected) child.send("resume"); }
    } else if(msg==="held" || msg==="held-closed") ctx[msg]=true;
    else if(msg==="tlsDenied") ctx.tlsDenied=true;
    else if(msg.sqlCode) ctx.codes.push(msg.sqlCode);
    else ctx.trace.push(msg.verb+" "+msg.status);
  });
  return {port,async close(){
    if(child.connected) child.disconnect();
    const [code]=await exit;
    assert.equal(output,0);
    assert.equal(code,0);
  }};
}

// Only synthetic, unrelated credentials are used here. Request metadata
// cannot choose the grant. Rejected wire input must not reach the database.
async function checkListener(pki,password) {
  const ctx={trace:[],codes:[]};
  const child=await start({server:pki.server,ca:pki.clientCa,password},ctx);
  const host="mcp.example.com";
  const call=(identity,headers={},path="/complete",body="")=>new Promise((resolve,reject)=>{
    const req=request({host:"127.0.0.1",port:child.port,servername:host,agent:false,
      method:"POST",path,headers:{host:host+":"+child.port,...headers},
      ...identity,ca:pki.serverCa,minVersion:"TLSv1.3"},res=>{
      let length=0;
      res.on("data",bytes=>length+=bytes.length);
      res.on("end",()=>resolve([res.statusCode,length,res.headers["cache-control"]]));
    });
    req.setTimeout(3000,()=>req.destroy());
    req.on("error",reject);
    req.end(body);
  });
  try {
    for (const identity of [{},pki.expired,pki.other,pki.wrongPurpose]) {
      const response=await call(identity).catch(()=>null);
      if(response) assert.deepEqual(response,[403,0,"no-store"]);
    }
    for(const headers of [{authorization:"not-a-credential"},{cookie:"unused"},
        {"x-forwarded-client-cert":"unused"},{host:"other.example.com"}]){
      assert.deepEqual(await call(pki.a,headers),[403,0,"no-store"]);
    }
    assert.deepEqual(await call(pki.a,{},"/complete","{}"),[403,0,"no-store"]);
    assert.deepEqual(await call(pki.a,{},"/session"),[403,0,"no-store"]);
    for(const identity of [pki.a,pki.sameKey]){
      assert.deepEqual(await call(identity),[403,0,"no-store"]);
    }
  } finally { await child.close(); }
  assert.deepEqual(ctx.trace,["POST 403","POST 403"]);
  assert.deepEqual(ctx.codes,[]);
}

// Hold only the row/audit barrier; observe actual waiting transactions,
// never rely on a sleep to choose which operation wins.
export async function completionBarrier({admin,until,stop},ctx,parallel=false) {
  let ready;
  const started=new Promise(resolve=>{ready=resolve;});
  ctx.wait=admin.begin(async tx=>{
    if(parallel) await tx`SELECT request_id FROM enrollment.jobs WHERE request_id=${ctx.id} FOR UPDATE`;
    else await tx`LOCK TABLE enrollment.audit IN SHARE MODE`;
    ready();
    await until(async()=>{
      await tx`SELECT pg_stat_clear_snapshot()`;
      const rows=await tx`SELECT pid FROM pg_stat_activity WHERE usename='completion_app'
        AND wait_event_type='Lock' AND query ILIKE '%completion.confirm%'
        AND (${parallel} OR pg_backend_pid()=ANY(pg_blocking_pids(pid)))`;
      return rows.length===(parallel?2:1);
    });
    if(!parallel) await stop(tx);
  }).catch(e=>{ctx.error??=e;ready();});
  await started;
}

export async function runCompletion({admin,db,sql,prepared,certificate,until,mark,stop,open,root,pki,actor}){
  mark("C2-00 separate roles and immutable evidence");
  const password=random();
  await admin.unsafe("ALTER ROLE completion_app PASSWORD '"+password+"'");
  const limited=postgres({host:"postgres",database:"summary_c1_test",username:"completion_app",
    password,max:1,onnotice(){}});
  try {
    for(const statement of ["SET ROLE completion_owner","SET ROLE registration_app",
      "SELECT uid FROM inventory.nodes","SELECT * FROM auth.sessions",
      "SELECT * FROM completion.approved","SELECT * FROM signing.results",
      "INSERT INTO auth.mcp_connections DEFAULT VALUES","UPDATE enrollment.jobs SET connection_id=NULL",
      "INSERT INTO auth.mcp_sessions DEFAULT VALUES","INSERT INTO enrollment.audit DEFAULT VALUES",
      "SELECT signing.take()","SELECT completion.resolve(null,null,true)"]){
      await assert.rejects(async()=>limited.unsafe(statement),failure);
    }
    for(const statement of ["SELECT completion.confirm(null,null)","SELECT completion.status(null,null)",
      "UPDATE completion.approved SET scope='other'"]){
      await assert.rejects(async()=>db.execute(sql.raw(statement)),failure);
    }
    await assert.rejects(async()=>db.execute(sql`INSERT INTO enrollment.audit(event,subject,actor)
      VALUES('activated',gen_random_uuid(),${actor})`),e=>(e.cause?.code??e.code)==="P0001");
  } finally { await limited.end(); }

  mark("C2-00 transport, unregistered credentials and bodyless response");
  await checkListener(pki,password);
  const ca=new X509Certificate(root.der).toString();
  const [login]=await admin`SELECT * FROM auth.sessions WHERE user_id=${actor}`;
  const grant=async uid=>admin`SELECT * FROM auth.mcp_connections WHERE node_uids=ARRAY[${uid}::uuid]`;
  const [post,get]=["POST 204","GET 204"];
  const denied=["POST 403"];
  let signatures=0;
  async function scenario(name,{trace=denied,success=false,stored=success,fault="none",parallel=false,
      beforePreview,consentOverlap=false,before,after,codes=[],restore,serverCa=ca,pending=false}={}){
    mark(name);
    const ctx={trace:[],codes:[]};
    const children=[];
    try {
      for(let i=0;i<(parallel?2:1);i++){
        children.push(await start({server:pki.server,ca:serverCa,password,fault},ctx,after));
      }
      const result=await prepared(async(id,v,uid)=>{
        assert.equal(await enqueue(id),"queued");
        const original=await certificate(id);
        signatures++;
        assert.equal(await acceptResult(id),"issued");
        Object.assign(ctx,{id,v,original,uid});
      },3600000,{
        issuer:root.der,ports:children.map(c=>c.port),beforePreview,consentOverlap,challenge,
        async collect(input){
          try {
            const out=await collect(input);
            assert(Buffer.from(out.der).equals(ctx.original.der));
            assert.equal((await grant(ctx.uid)).length,0);
            await before?.(ctx);
            ctx.released=true;
            return out;
          } catch(e){ctx.error??=e;return "denied";}
        }
      });
      if(ctx.wait) await ctx.wait;
      if(ctx.error) throw ctx.error;
      assert(ctx.released);
      if(ctx.codes.join()!==codes.join()) console.log("test: SQL states",ctx.codes.join());
      assert.deepEqual(ctx.codes,codes);
      if(ctx.trace.join()!==trace.join()) console.log("test: observed",ctx.trace.join());
      assert.deepEqual(ctx.trace,trace);
      if (serverCa!==ca) {
        // TLS can deliver an alert or simply close before an HTTP decision.
        // Neither is a positive acknowledgement; no handler or DB write may run.
        assert(["denied","pending"].includes(result.completion));
        assert.equal(ctx.tlsDenied,true);
        assert.equal(ctx.trace.length,0);
      } else {
        assert.equal(result.completion,success?"complete":pending?"pending":"denied");
      }
      const [job]=await admin`SELECT connection_id FROM enrollment.jobs WHERE request_id=${ctx.id}`;
      const rows=await grant(ctx.uid);
      assert.equal(rows.length,Number(stored));
      assert.equal(job.connection_id,rows[0]?.id??null);
      const events=await admin`SELECT event,actor FROM enrollment.audit WHERE subject=${ctx.id}
          AND event='activated'`;
      assert.equal(events.length,Number(stored));
      if(stored){
        const [row]=rows;
        assert.equal(events[0].actor,actor);
        assert.equal(row.issuer_id,actor);
        assert.equal(row.peer_hash,ctx.v.peer);
        assert.equal(row.leaf_hash,ctx.original.leaf);
        assert.equal(row.scope,"status.summary.read");
        assert.equal(row.policy_version,1);
        assert.equal(row.expires_at.getTime(),ctx.v.expires);
        assert.deepEqual(row.node_uids,[ctx.uid]);
        assert.equal(row.last_used_at,null);
      }
      return ctx;
    } finally {
      await Promise.all(children.map(c=>c.close()));
      await restore?.(ctx);
    }
  }

  const barrier=(ctx,parallel)=>completionBarrier({admin,until,stop},ctx,parallel);
  const first=await scenario("C2-01 one original device, ordinary status change, one completion",{
    success:true,trace:[post],
    before:({uid})=>admin`UPDATE inventory.nodes SET meta='{"maintenance":true}'::jsonb WHERE uid=${uid}`});
  for(const [peer,leaf] of [[first.v.peer,random()],[random(),first.original.leaf]]){
    const [s]=await admin`SELECT completion.confirm(${peer},${leaf}) AS state`;
    assert.equal(s.state,"denied");
  }
  await scenario("C2-02 two listeners waiting on one job",{success:true,parallel:true,
    trace:[post,post],before:ctx=>barrier(ctx,true)});
  await scenario("C2-03 lost reply, logout, read-only confirmation",{success:true,fault:"lost",
    trace:[post,get],after:()=>admin`DELETE FROM auth.sessions WHERE user_id=${actor}`,
    restore:()=>admin`INSERT INTO auth.sessions ${admin(login)}`});
  await scenario("C2-04 transaction rollback, status then one retry",{success:true,fault:"rollback",
    trace:["POST 503","GET 202",post]});
  await scenario("C2-05 unknown status after commit, no replay",{fault:"unknown",
    stored:true,pending:true,trace:[post,"GET 503"]});
  await scenario("C2-06 audit failure rolls back all writes",{
    before:()=>admin`ALTER TABLE enrollment.audit ADD CONSTRAINT no_completion
      CHECK(event<>'activated') NOT VALID`,
    restore:()=>admin`ALTER TABLE enrollment.audit DROP CONSTRAINT no_completion`,
    pending:true,codes:["23514","23514"],trace:["POST 503","GET 202","POST 503","GET 202"]});
  await scenario("C2-07 expired administrator session",{
    before:()=>admin`UPDATE auth.sessions SET expires_at=clock_timestamp() WHERE user_id=${actor}`,
    restore:()=>admin`UPDATE auth.sessions SET expires_at=${login.expires_at} WHERE user_id=${actor}`});
  await scenario("C2-08 archive and restore before completion",{
    async before({uid}){
      await admin`UPDATE inventory.nodes SET archived_at=clock_timestamp() WHERE uid=${uid}`;
      await admin`UPDATE inventory.nodes SET archived_at=NULL WHERE uid=${uid}`;
    }});
  await scenario("C2-09 no release evidence",{
    before:({id})=>admin`DELETE FROM pickup.releases WHERE challenge_id IN
      (SELECT id FROM pickup.challenges WHERE request_id=${id})`});
  await scenario("C2-10 policy changed before first use",{
    before:()=>admin`UPDATE enrollment.proof_policy SET issuance_version=2`,
    restore:()=>admin`UPDATE enrollment.proof_policy SET issuance_version=1`});
  const stopped=await scenario("C2-11 stop wins during audit",{before:ctx=>barrier(ctx,false),
    codes:["P0502"],restore:open});
  const [late]=await admin`SELECT completion.confirm(${stopped.v.peer},${stopped.original.leaf}) AS state`;
  assert.equal(late.state,"denied");
  await scenario("C2-12 committed before stop, history survives",{fault:"lost",stored:true,
    trace:[post,"GET 403"],after:()=>stop(admin),restore:open});
  await scenario("C2-13 committed before revocation",{fault:"lost",stored:true,
    trace:[post,"GET 403"],after:({uid})=>admin`UPDATE auth.mcp_connections SET revoked_at=clock_timestamp()
      WHERE node_uids=ARRAY[${uid}::uuid]`});
  await scenario("C2-14 committed before archive",{fault:"lost",stored:true,
    trace:[post,"GET 403"],after:({uid})=>admin`UPDATE inventory.nodes SET archived_at=clock_timestamp()
      WHERE uid=${uid}`});
  await scenario("C2-15 overlapping grant expires without a version change",{
    consentOverlap:true,
    beforePreview:uid=>admin`INSERT INTO auth.summary_keys(issuer_id,name,scope,policy_version,node_uids,
      preview_until,key_hash,issued_at,expires_at)
      VALUES (${actor},'sample','status.summary.read',1,${[uid]},now(),${random()},now(),now()+interval '3 seconds')`,
    async before({uid}){
      await until(async()=> (await admin`SELECT 1 FROM auth.summary_keys WHERE node_uids=ARRAY[${uid}::uuid]
        AND expires_at<=clock_timestamp()`).length);
    }});
  await scenario("C2-16 unrelated trust root rejects device TLS",{trace:[],serverCa:pki.clientCa});
  await scenario("C2-17 registration deadline while holding a valid certificate",{
    beforePreview:(_,id)=>admin`UPDATE enrollment.requests SET deadline=clock_timestamp()+interval '4 seconds'
      WHERE id=${id}`,
    before:({id})=>until(async()=> (await admin`SELECT 1 FROM enrollment.requests
      WHERE id=${id} AND deadline<=clock_timestamp()`).length)});
  await scenario("C2-18 prior installation cannot complete",{
    before:()=>admin`UPDATE auth.summary_control SET installation=gen_random_uuid() WHERE id=1`});
  assert.equal(signatures,18);
  assert.equal((await admin`SELECT 1 FROM signing.results`).length,signatures);
  assert.equal((await admin`SELECT 1 FROM auth.mcp_connections`).length,8);
  assert.equal((await admin`SELECT 1 FROM enrollment.audit WHERE event='activated'`).length,8);
  assert.equal((await admin`SELECT 1 FROM auth.mcp_sessions`).length,0);
  assert.equal((await admin`SELECT 1 FROM auth.mcp_reads WHERE reason='ok'`).length,0);
  console.log("ok: C2-00..18, eight linked grants and completion events, no sessions or reads");
}
