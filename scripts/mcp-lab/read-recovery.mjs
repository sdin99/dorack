// Runs only in the isolated coordinator. Compare committed rows with the
// reader's wire trace at each explicit call, including the failed calls.
import assert from "node:assert/strict";
import {fork} from "node:child_process";
import {createHash,randomBytes} from "node:crypto";
import {once} from "node:events";

const random=()=>randomBytes(32).toString("hex");
const gate=async db=>(await db`SELECT stop_generation AS generation,registration_epoch AS epoch,
  registration_locked AS locked,paused FROM auth.summary_control WHERE id=1`)[0];

// Two stops, with a real preview between them. The reviewer cannot stop,
// mint sessions, change targets or read summaries. Do not send its fixture
// credentials to the device, registration worker or loopback readers.
export async function reviewAfterStops(admin,actor,id,stop){
  const initial=await gate(admin);
  const [grant]=await admin`SELECT revision FROM auth.mcp_connections WHERE id=${id}`;
  const password=random(), secret=random(), cookie=random();
  const digest=createHash("sha256").update(cookie+secret).digest("hex");
  await admin`INSERT INTO auth.sessions(user_id,token_hash,expires_at)
      VALUES(${actor},${digest},clock_timestamp()+interval '1 minute')`;
  try {
    await admin.unsafe("ALTER ROLE mcp_reviewer LOGIN PASSWORD '"+password+"'");
    await stop(admin);
    const child=fork("/app/resume-review.mjs",[],{env:{MCP_REVIEW_TEST:"1"},
      stdio:["ignore","pipe","pipe","ipc"],timeout:8000});
    let bytes=0;
    for(const stream of [child.stdout,child.stderr])stream.on("data",b=>bytes+=b.length);
    const closed=once(child,"close");
    try{
      const ready=once(child,"message");
      child.send({id,password,secret,cookie});
      const [phase]=await Promise.race([ready,closed]);
      if(typeof phase==="number")console.log("test: review exit",phase);
      assert.equal(phase,"previewed");
      await stop(admin);
      child.send("stopped");
      const exit=await closed;
      if(exit[0]!==0)console.log("test: review exit",exit[0]);
      assert.deepEqual(exit,[0,null]);
      assert.equal(bytes,0);
    } finally {
      if(child.exitCode===null && !child.signalCode)child.kill();
      await closed;
    }
  } finally {
    await admin.unsafe("ALTER ROLE mcp_reviewer NOLOGIN PASSWORD NULL");
    await admin`DELETE FROM auth.sessions WHERE token_hash=${digest}`;
  }
  const current=await gate(admin);
  assert.deepEqual(current,{generation:initial.generation+2,epoch:initial.epoch+2,locked:true,paused:true});
  const [updated]=await admin`SELECT revision,approved_generation FROM auth.mcp_connections WHERE id=${id}`;
  assert.equal(updated.revision,grant.revision+1);
  assert.equal(updated.approved_generation,current.generation);
  const actions=await admin`SELECT actor_id,revision,action FROM auth.mcp_actions WHERE connection_id=${id}`;
  assert.equal(actions.length,1);
  assert.equal(actions[0].action,"resume");
  assert.equal(actions[0].actor_id,actor);
  assert.equal(actions[0].revision,updated.revision);
}

export function readRecovery(name,ctx,{admin,actor,stop,until,readers,readerTrace}){
  let initial,barrier;
  const success=["POST 200","GET 200"];
  const resumed=[...success,"GET 403"];
  const dropped=["POST 200","GET 0"];

  async function check(trace,stops,attempts,allowed,denied=0){
    if(barrier)await barrier;
    await until(()=>readerTrace().length>=trace.length);
    assert.deepEqual(readerTrace(),trace);
    const expected=stops ? {generation:initial.generation+stops,epoch:initial.epoch+stops,
      locked:true,paused:true}:initial;
    assert.deepEqual(await gate(admin),expected);
    const [grant]=await admin`SELECT revision,approved_generation,last_used_at,
        cardinality(attempt_times) AS attempts FROM auth.mcp_connections WHERE id=${ctx.grant}`;
    const changed=stops===2;
    assert.equal(grant.revision,changed?2:1);
    assert.equal(grant.approved_generation,changed?expected.generation:initial.generation);
    assert.equal(grant.attempts,attempts);
    assert.equal(!!grant.last_used_at,allowed>0);
    const rows=await admin`SELECT connection_id,revision,generation,expires_at-issued_at<=interval '5 minutes' AND
        expires_at>clock_timestamp()+interval '10 seconds' AS fresh
      FROM auth.mcp_sessions ORDER BY issued_at`;
    assert.equal(rows.length,trace.filter(s=>s==="POST 200").length);
    for(const [i,row] of rows.entries()){
      assert.equal(row.connection_id,ctx.grant);
      assert.equal(row.fresh,true);
      assert.equal(row.revision,i+1);
      assert.equal(row.generation,i?expected.generation:initial.generation);
    }
    const audit=await admin`SELECT connection_id,reason,revision,attempts FROM auth.mcp_reads ORDER BY occurred_at`;
    const ok=audit.filter(r=>r.reason==="ok");
    assert.equal(ok.length,allowed);
    assert.equal(audit.length,allowed+denied);
    assert.equal(audit.filter(r=>r.reason==="denied" && r.attempts===1).length,denied);
    for(const [i,row] of ok.entries()){
      assert.equal(row.connection_id,ctx.grant);
      assert.equal(row.revision,changed?i+1:1);
    }
  }
  async function arm(session){
    const ready=Promise.withResolvers();
    // The stop commits with lock release, after a distinct reader is
    // demonstrably blocked by this transaction on the intended table.
    barrier=admin.begin(async tx=>{
      if(session)await tx`LOCK TABLE auth.mcp_sessions IN SHARE MODE`;
      else await tx`LOCK TABLE auth.mcp_reads IN SHARE MODE`;
      ready.resolve();
      await until(async()=>{
        await tx`SELECT pg_stat_clear_snapshot()`;
        const waiting=await tx`SELECT 1 FROM pg_stat_activity WHERE usename='mcp_reader'
          AND wait_event_type='Lock' AND pg_backend_pid()=ANY(pg_blocking_pids(pid))
          AND query ILIKE ${session?"%mcp_sessions%":"%mcp_reads%"}`;
        return waiting.length===1;
      });
      await stop(tx);
    });
    barrier.catch(ready.reject);
    await ready.promise;
  }
  return {
    async ready(){
      initial=await gate(admin);
      assert.equal(initial.locked,false);
      if(name==="lost-read")await readers[0].drop();
      if(name==="stop-session" || name==="stop-read")await arm(name==="stop-session");
    },
    async review(){
      assert.equal(name,"resume");
      await check(success,0,1,1);
      await reviewAfterStops(admin,actor,ctx.grant,stop);
      await check(success,2,1,1);
    },
    async retry(){
      if(name==="resume")await check(resumed,2,1,1,1);
      else {
        assert.equal(name,"lost-read");
        await check(dropped,0,1,1);
      }
    },
    async finish(){
      switch(name){
        case "stop-session":return check(["POST 503"],1,0,0);
        case "stop-read":return check(["POST 200","GET 403"],1,1,0,1);
        case "lost-read":return check([...dropped,"GET 200"],0,2,2);
        case "resume":return check([...resumed,...success],2,2,2,1);
        default:throw Error("unknown read case");
      }
    }
  };
}
