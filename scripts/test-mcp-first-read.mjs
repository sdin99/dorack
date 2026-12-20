// Only disposable fixtures. No diagnostics contain a wire body, a target
// identifier, a registration receipt, or an actual credential.
import assert from "node:assert/strict";
import {fork} from "node:child_process";
import {randomBytes,randomUUID,X509Certificate} from "node:crypto";
import {once} from "node:events";
import {readFileSync} from "node:fs";
import {request} from "node:https";
import postgres from "postgres";
import {challenge,collect} from "./pickup.mjs";
import {enqueue,acceptResult} from "./issuance.mjs";
import {completionBarrier,start} from "./test-mcp-completion.mjs";
import {trial,observe} from "/test-input/mcp-lab/windows-cases.mjs";
import {readRecovery,reviewAfterStops} from "/test-input/mcp-lab/read-recovery.mjs";
import {exerciseDevice,unavailable} from "/test-input/mcp-lab/rust-client.mjs";

const random=()=>randomBytes(32).toString("hex");
const marker="C3_PRIVATE_"+random();
const args={name:"get_status_summary",arguments:{}};
const single={ok:0,warn:0,err:0,unknown:0,unmonitored:1,maintenance:0};
const six={ok:1,warn:2,err:3,unknown:4,unmonitored:5,maintenance:6};
function scan(value) {
  if(/C3_PRIVATE_|dorack_mcp_|BEGIN |Bearer |[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i.test(value))
    throw Error("unexpected private data");
}
let delivered=0;
function received(msg,expected=single) {
  const r=msg.result;
  assert(r && !r.isError && r.content?.length===1);
  assert.deepEqual(Object.keys(r.content[0]).sort(),["text","type"]);
  assert.equal(r.content[0].type,"text");
  assert.deepEqual(JSON.parse(r.content[0].text),expected);
  assert.deepEqual(r.structuredContent,expected);
  assert(Object.keys(r).every(k=>["content","structuredContent","isError","resultType"].includes(k)));
  delivered++;
}

async function reader(config) {
  const child=fork("/app/first-read.mjs",[],{env:{MCP_FIRST_READ_TEST:"1"},
    stdio:["ignore","pipe","pipe","ipc"]});
  let output=0;
  for(const stream of [child.stderr,child.stdout]) stream.on("data",b=>output+=b.length);
  const exit=once(child,"exit");
  const ready=once(child,"message");
  child.send(config);
  const [{port}]=await Promise.race([ready,exit.then(()=>{throw Error("Reader startup");})]);
  assert(port>0);
  const trace=[];
  child.on("message",m=>{if(m!=="armed") trace.push(m.method+" "+m.status);});
  const proc="/proc/"+child.pid;
  const env=readFileSync(proc+"/environ","utf8").split("\0").filter(Boolean);
  assert(env.includes("MCP_FIRST_READ_TEST=1"));
  // fork adds its own IPC descriptor and serialization mode before exec.
  assert(env.every(v=>/^(MCP_FIRST_READ_TEST=1|NODE_CHANNEL_FD=\d+|NODE_CHANNEL_SERIALIZATION_MODE=json)$/.test(v)));
  assert.equal(readFileSync(proc+"/cmdline","utf8"),process.execPath+"\0/app/first-read.mjs\0");
  return {port,trace,async drop(){
    const ack=once(child,"message");
    child.send("drop");
    assert.equal((await ack)[0],"armed");
  },async close(){
    if(child.connected) child.disconnect();
    const [code]=await exit;
    assert.equal(output,0);
    assert.equal(code,0);
  }};
}

async function roles(admin,password) {
  const test=postgres({host:"postgres",database:"summary_c1_test",username:"mcp_reader",password,max:1,onnotice(){}});
  try {
    for (const query of ["SELECT name FROM inventory.nodes","SELECT * FROM auth.sessions",
        "SELECT * FROM enrollment.requests","SELECT * FROM signing.results","SELECT completion.confirm(null,null)",
        "INSERT INTO auth.mcp_connections DEFAULT VALUES","UPDATE auth.mcp_connections SET revoked_at=now()",
        "UPDATE auth.users SET id=id","UPDATE auth.summary_control SET revision=revision",
        "SET ROLE lab","SET ROLE registration_app","SET ROLE completion_app","SET ROLE mcp_reviewer"]){
      await assert.rejects(async()=>test.unsafe(query),e=>e.code==="42501");
    }
  } finally { await test.end(); }
  assert.equal((await admin`SELECT 1 FROM auth.mcp_sessions`).length,0);
}

export async function runFirstRead({admin,prepared,certificate,until,mark,stop,open,root,pki,actor}){
  const windows=process.env.MCP_WINDOWS_TEST==="1";
  mark("C3-00 restricted reader logins and redaction control");
  assert.throws(()=>scan(marker));
  assert.throws(()=>scan(randomUUID()));
  const password=random(), completionPassword=random();
  await admin.unsafe("ALTER ROLE mcp_reader PASSWORD '"+password+"'");
  await admin.unsafe("ALTER ROLE completion_app PASSWORD '"+completionPassword+"'");
  await roles(admin,password);
  const ca=new X509Certificate(root.der).toString();
  const config={password,secret:random(),identity:{hostname:"mcp.example.com",...pki.server,clientCa:ca}};
  const readers=[];
  let signatures=0;
  const trace=()=>readers.flatMap(r=>r.trace);
  const reset=async()=>{
    await admin`UPDATE auth.summary_control SET paused=false,revision=revision+1,
      resumed_at=clock_timestamp(),resumed_by=${actor} WHERE id=1`;
    await open();
  };
  const sessions=id=>admin`SELECT expires_at,issued_at FROM auth.mcp_sessions WHERE connection_id=${id}`;
  const stats=async id=>(await admin`SELECT last_used_at AS used,cardinality(attempt_times) AS attempts,
      (SELECT count(*)::int FROM auth.mcp_reads WHERE reason='ok' AND connection_id=g.id) AS allowed
    FROM auth.mcp_connections g WHERE id=${id}`)[0];
  const held=async(tx,table)=>{
    await until(async()=>{
      await tx`SELECT pg_stat_clear_snapshot()`;
      const rows=await tx`SELECT 1 FROM pg_stat_activity WHERE usename='mcp_reader' AND wait_event_type='Lock'
        AND query ILIKE ${"%"+table+"%"}`;
      return rows.length;
    });
  };

  async function scenario(label,fn,{legacy=false,targets=async uid=>[uid],expected=single,
      fault="none",after,duration=3600000,outcome="complete"}={}){
    mark(label);
    const ctx={codes:[],trace:[]};
    const test=windows && trial(process.env.MCP_WINDOWS_CASE);
    const monitor=windows && observe(test,ctx,{admin,until,actor,stop,open,completionBarrier,readerTrace:trace});
    const calls=test.read?readRecovery(test.name,ctx,{admin,actor,stop,until,readers,readerTrace:trace}):null;
    const complete=await start({server:pki.server,ca,password:completionPassword,fault:windows?test.fault:fault},
      ctx,windows?monitor.onDecision:after);
    const attempts=trace().filter(s=>s==="POST 403").length;
    try {
      const result=await prepared(async(id,v,uid)=>{
        assert.deepEqual(v.summary,expected);
        assert.equal(await enqueue(id),"queued");
        const entry=await certificate(id);
        signatures++;
        if(signatures===1) await deniedWithoutLeaf();
        assert.equal(await acceptResult(id),"issued");
        Object.assign(ctx,{id,v,uid,entry});
      },duration,{
        issuer:root.der,ports:[complete.port],reads:readers.map(r=>r.port),targets,challenge,
        ...(windows?{trial:test,monitor,calls,beforePreview:monitor.beforePreview}:{}),
        async collect(input){
          try{
            const out=await collect(input);
            assert(Buffer.from(out.der).equals(ctx.entry.der));
            if(windows) await monitor.onCollect();
            ctx.delivered=true;
            return out;
          }catch(e){ctx.error??=e;return "denied";}
        },
        async onReady(child){
          assert.equal(outcome,"complete");
          const [grant]=await admin`SELECT g.* FROM auth.mcp_connections g JOIN enrollment.jobs j
            ON g.id=j.connection_id WHERE j.request_id=${ctx.id}`;
          assert(grant && grant.leaf_hash===ctx.entry.leaf && grant.peer_hash===ctx.v.peer);
          assert.deepEqual(grant.node_uids,ctx.v.ids);
          ctx.grant=grant.id;
          if(windows){
            assert.equal((await sessions(ctx.grant)).length,0);
            assert.deepEqual(await stats(ctx.grant),{used:null,attempts:0,allowed:0});
            assert.equal((await admin`SELECT 1 FROM auth.mcp_reads`).length,0);
            return;
          }
          await exerciseDevice(child,legacy,async c=>{
            assert.equal((await c.request("tools/call",{...args,arguments:{uid:marker}})).error.code,-32602);
            assert.equal((await sessions(ctx.grant)).length,0);
            assert.deepEqual(await stats(ctx.grant),{used:null,attempts:0,allowed:0});
            await fn(c,ctx.grant,ctx);
          },scan);
        }
      });
      if(ctx.error) throw ctx.error;
      if(windows && result.probe){
        assert.equal(signatures,0);
        for(const table of ["enrollment.requests","auth.mcp_connections","auth.mcp_sessions","auth.mcp_reads"]){
          assert.equal((await admin.unsafe("SELECT 1 FROM "+table)).length,0);
        }
        console.log("ok: Windows bridge control only");
        return;
      }
      assert(ctx.delivered);
      if(windows) {
        assert.equal(result.completion,test.blocked?"blocked":"complete");
        await monitor.finish();
        assert.equal(signatures,1);
        assert.equal((await admin`SELECT 1 FROM signing.results`).length,1);
        if(calls){
          assert(ctx.grant);
          await calls.finish();
          for(const row of await sessions(ctx.grant))assert(row.expires_at.getTime()<=ctx.v.expires);
          console.log(test.summary);
          return;
        }
        if(test.sessionDenied){
          assert(ctx.grant);
          await until(()=>trace().includes("POST 403"));
          assert.deepEqual(trace(),["POST 403"]);
          assert.deepEqual(await stats(ctx.grant),{used:null,attempts:0,allowed:0});
          console.log(test.summary);
          return;
        }
        if(test.blocked){
          assert.deepEqual(trace(),[]);
          assert(!ctx.grant);
          console.log(test.summary);
          return;
        }
        assert.equal((await sessions(ctx.grant)).length,1);
        const counts=await stats(ctx.grant);
        assert(counts.used && counts.allowed===1 && counts.attempts===1);
        await until(()=>trace().includes("GET 200"));
        assert.deepEqual(trace(),["POST 200","GET 200"]);
        console.log(test.summary);
      } else {
        assert.equal(result.completion,outcome);
        assert.equal(ctx.trace[0],outcome==="denied"?"POST 403":"POST 204");
        await until(()=>trace().filter(s=>s==="POST 403").length>attempts);
      }
      const [job]=await admin`SELECT connection_id FROM enrollment.jobs WHERE request_id=${ctx.id}`;
      if(outcome==="denied") assert.equal(job.connection_id,null);
      if(outcome==="pending"){
        assert(job.connection_id);
        assert.equal((await sessions(job.connection_id)).length,0);
        assert.equal((await stats(job.connection_id)).attempts,0);
      }
      if(ctx.grant) for(const row of await sessions(ctx.grant)){
        assert(row.expires_at>row.issued_at && row.expires_at-row.issued_at<=300000);
        assert(row.expires_at.getTime()<=ctx.v.expires);
      }
    } finally { await complete.close(); }
  }

  async function deniedWithoutLeaf(){
    const {port}=readers[0];
    for(const identity of [{},pki.tlsFixture]){
      const status=await new Promise((resolve,reject)=>{
        const req=request({host:"127.0.0.1",port,servername:"mcp.example.com",agent:false,
          method:"POST",path:"/internal/mcp/v1/session",headers:{host:"mcp.example.com:"+port},
          ...identity,ca:pki.serverCa,minVersion:"TLSv1.3"},res=>{
          res.resume();
          resolve(res.statusCode);
        });
        req.setTimeout(3000,()=>req.destroy(Error("session check timed out")));
        req.on("error",e=>/^(ERR_SSL_|ECONNRESET)/.test(e.code)?resolve(null):reject(e));
        req.end();
      });
      assert(status===null || status===403);
    }
    assert.equal((await admin`SELECT 1 FROM auth.mcp_sessions`).length,0);
  }
  try {
    for(let i=0;i<2;i++) readers.push(await reader(config));
    await deniedWithoutLeaf();
    let outside;
    async function targets(first){
      const ids=[];
      const probe={type:"tcp",port:5432};
      const reading=status=>({status,lastCheckedAt:new Date().toISOString(),reason:marker});
      for(const [state,n] of Object.entries(six))for(let i=0;i<n;i++){
        const meta={label:marker,address:marker,relations:[marker],logs:[marker]};
        if (state==="maintenance") meta.maintenance=true;
        else if(state!=="unmonitored"){
          meta.probe=probe;
          if(state!=="unknown") meta.observed={health:reading(state)};
          if(state==="err" && !i) {
            meta.softwareProbes={a:probe,b:probe};
            meta.observed={health:reading("ok"),software:{a:{health:reading("err")},b:{health:reading("err")}}};
          }
        }
        if(!ids.length){
          await admin`UPDATE inventory.nodes SET meta=${admin.json(meta)},name=${marker} WHERE uid=${first}`;
          ids.push(first);
        }else{
          const [row]=await admin`INSERT INTO inventory.nodes(id,name,type,meta)
            VALUES(${randomUUID()},${marker},'vm',${admin.json(meta)}) RETURNING uid`;
          ids.push(row.uid);
        }
      }
      [outside]=await admin`INSERT INTO inventory.nodes(id,name,type) VALUES(${randomUUID()},${marker},'vm') RETURNING uid`;
      return ids;
    }
    if(windows) return await scenario("Windows device integration",null,{targets,expected:six});
    await scenario("C3-01 six unequal counts, fixed targets, shared read limit",async(c,id,ctx)=>{
      const pair=[c.write("tools/call",args),c.write("tools/call",args)];
      for(let i=0;i<2;i++){
        const msg=await c.receive();
        assert(pair.includes(msg.id));
        pair.splice(pair.indexOf(msg.id),1);
        received(msg,six);
      }
      assert.equal((await sessions(id)).length,1);
      await admin`UPDATE inventory.nodes SET meta='{"maintenance":true}'::jsonb WHERE uid=${outside.uid}`;
      received(await c.call(),six);
      await admin`UPDATE inventory.nodes SET meta='{"maintenance":true}'::jsonb WHERE uid=${ctx.uid}`;
      for(let i=0;i<3;i++) received(await c.call(),{...six,ok:0,maintenance:7});
      unavailable(await c.call());
      await until(()=>trace().includes("GET 429"));
      assert(readers.every(r=>r.trace.includes("GET 200")));
      const s=await stats(id);
      assert(s.used && s.allowed===6 && s.attempts===6);
      assert.equal((await sessions(id)).length,1);
    },{targets,expected:six});
    await scenario("C3-02 legacy first read, repeated stop and independent unlock",async(c,id)=>{
      received(await c.call());
      const saved=await stats(id);
      await stop(admin);
      unavailable(await c.call());
      await stop(admin);
      await reset();
      unavailable(await c.call());
      assert.equal((await sessions(id)).length,1);
      assert.deepEqual(await stats(id),saved);
      // Exercise the isolated reviewer before any persisted Windows key.
      await reviewAfterStops(admin,actor,id,stop);
      assert.equal((await sessions(id)).length,1);
      assert.deepEqual(await stats(id),saved);
      await reset();
    },{legacy:true});
    await scenario("C3-03 revoke after reservation during inventory wait",async(c,id,{uid})=>{
      received(await c.call());
      const saved=await stats(id);
      await admin.begin(async tx=>{
        await tx`SELECT uid FROM inventory.nodes WHERE uid=${uid} FOR UPDATE`;
        c.write("tools/call",args);
        await held(tx,"nodes");
        await tx`UPDATE auth.mcp_connections SET revoked_at=clock_timestamp() WHERE id=${id}`;
      });
      unavailable(await c.receive());
      unavailable(await c.call());
      assert.deepEqual(await stats(id),{...saved,attempts:2});
    });
    await scenario("C3-04 restored target cannot revive old session",async(c,id,{uid})=>{
      received(await c.call());
      await admin`UPDATE inventory.nodes SET archived_at=clock_timestamp() WHERE uid=${uid}`;
      await admin`UPDATE inventory.nodes SET archived_at=NULL WHERE uid=${uid}`;
      unavailable(await c.call());
      unavailable(await c.call());
      assert.equal((await stats(id)).allowed,1);
    });
    await scenario("C3-05 failed success audit consumes a slot only",async(c,id)=>{
      await admin`ALTER TABLE auth.mcp_reads ADD CONSTRAINT fail_ok CHECK(reason<>'ok') NOT VALID`;
      try { unavailable(await c.call()); }
      finally { await admin`ALTER TABLE auth.mcp_reads DROP CONSTRAINT fail_ok`; }
      assert.deepEqual(await stats(id),{used:null,attempts:1,allowed:0});
      received(await c.call());
      assert.equal((await stats(id)).attempts,2);
    });
    await scenario("C3-06 stop during final audit",async(c,id)=>{
      await admin.begin(async tx=>{
        await tx`LOCK TABLE auth.mcp_reads IN SHARE MODE`;
        c.write("tools/call",args);
        await held(tx,"mcp_reads");
        await stop(tx);
      });
      unavailable(await c.receive());
      await reset();
      unavailable(await c.call());
      assert.deepEqual(await stats(id),{used:null,attempts:1,allowed:0});
    });
    await scenario("C3-07 stop beats session commit",async(c,id)=>{
      await admin.begin(async tx=>{
        await tx`LOCK TABLE auth.mcp_sessions IN SHARE MODE`;
        c.write("tools/call",args);
        await held(tx,"mcp_sessions");
        await stop(tx);
      });
      unavailable(await c.receive());
      await reset();
      unavailable(await c.call());
      assert.equal((await sessions(id)).length,0);
      assert.equal((await stats(id)).allowed,0);
    });
    await scenario("C3-08 lost reply after audit commit, no transparent retry",async(c,id)=>{
      // Negative preflight uses reader zero. The session uses reader one.
      await readers[0].drop();
      unavailable(await c.call());
      const s=await stats(id);
      assert(s.used && s.allowed===1 && s.attempts===1);
      received(await c.call());
      assert.equal((await stats(id)).allowed,2);
    });
    await scenario("C3-09 emergency stop after release before completion",null,{
      outcome:"denied",fault:"before",after:()=>stop(admin)});
    await reset();
    await scenario("C3-10 unavailable completion status never starts MCP",null,{
      outcome:"pending",fault:"unknown"});
    await scenario("C3-11 session rotation shares the same six read slots",async(c,id)=>{
      for(let i=1;i<=12;i++){
        const msg=await c.call();
        if(i<=6) received(msg); else unavailable(msg);
        assert.equal((await sessions(id)).length,i);
        // Expire in the fixture database while leaving the device cache intact.
        await admin`UPDATE auth.mcp_sessions SET expires_at=clock_timestamp()
          WHERE connection_id=${id} AND expires_at>clock_timestamp()`;
        unavailable(await c.call());
      }
      unavailable(await c.call());
      await until(()=>trace().includes("POST 429"));
      assert.equal((await sessions(id)).length,12);
      assert.equal((await stats(id)).attempts,6);
      assert.equal((await stats(id)).allowed,6);
    });
    await scenario("C3-12 cancellation closes a blocked read",async(c,id,{uid})=>{
      received(await c.call());
      const closed=()=>trace().filter(v=>v==="GET 0").length;
      const baseline=closed();
      await admin.begin(async tx=>{
        await tx`SELECT uid FROM inventory.nodes WHERE uid=${uid} FOR UPDATE`;
        const requestId=c.write("tools/call",args);
        await held(tx,"nodes");
        c.write("notifications/cancelled",{requestId,reason:marker},true);
        await until(()=>closed()>baseline);
      });
      const next=c.write("tools/list");
      let reply=await c.receive();
      if(reply.id!==next){
        if(!reply.error) unavailable(reply);
        reply=await c.receive();
      }
      assert.equal(reply.id,next);
      received(await c.call());
      const state=await stats(id);
      assert.equal(state.attempts,3);
      assert.equal(state.allowed,2);
    });
    await scenario("C3-13 real credential expiry",async(c,id,ctx)=>{
      received(await c.call());
      assert.equal((await sessions(id))[0].expires_at.getTime(),ctx.v.expires);
      await until(()=>Date.now()>=ctx.v.expires);
      unavailable(await c.call());
      assert.equal((await stats(id)).allowed,1);
    },{duration:5500});
    await scenario("C3-14 timeout and EOF during inventory wait",async(c,id,{uid})=>{
      received(await c.call());
      for(const eof of [false,true]){
        const closed=()=>trace().filter(v=>v==="GET 0").length;
        const baseline=closed();
        await admin.begin(async tx=>{
          await tx`SELECT uid FROM inventory.nodes WHERE uid=${uid} FOR UPDATE`;
          c.write("tools/call",args);
          await held(tx,"nodes");
          if(eof) await c.close(); else unavailable(await c.receive());
          await until(()=>closed()>baseline);
        });
      }
      const state=await stats(id);
      assert.equal(state.attempts,3);
      assert.equal(state.allowed,1);
    });
    mark("C3-15 metadata-only audit, no raw credential or target markers");
    assert.equal(signatures,14);
    assert.equal(delivered,21);
    assert.equal((await admin`SELECT 1 FROM signing.results`).length,14);
    assert.equal((await admin`SELECT 1 FROM auth.mcp_connections`).length,13);
    const audit=await admin`SELECT * FROM auth.mcp_reads`;
    assert.equal(audit.filter(r=>r.reason==="ok").length,22);
    for(const row of audit) assert.deepEqual(Object.keys(row).sort(),
      ["attempts","connection_id","minute","occurred_at","policy_version","reason","request_id","revision"]);
    const [privateRows]=await admin`SELECT EXISTS(
      SELECT FROM auth.mcp_reads a JOIN inventory.nodes n ON a.connection_id=n.uid OR a.request_id=n.uid
      UNION ALL SELECT FROM enrollment.audit a JOIN inventory.nodes n ON a.subject=n.uid OR a.actor=n.uid
      UNION ALL SELECT FROM auth.mcp_sessions WHERE token_hash !~ '^[0-9a-f]{64}$'
    ) AS leaked`;
    assert.equal(privateRows.leaked,false);
    console.log("ok: C3-00..15, same-key MCP first read, 22 authorized, 21 received, stop and release boundary");
  } finally { await Promise.all(readers.map(r=>r.close())); }
}
