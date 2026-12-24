// Only the disposable lab coordinator sees the wire messages for fault injection.
import assert from "node:assert/strict";
import {generateKeyPairSync,randomBytes,randomUUID,sign} from "node:crypto";
import {challenge,collect,transcript} from "./pickup.mjs";
import {enqueue,acceptResult} from "./issuance.mjs";

const denied = async p => assert.equal(await p,"denied");
const one = pair => {
  assert.equal(pair.filter(v=>v==="denied").length,1);
  const value=pair.find(v=>typeof v==="object");
  assert(value);
  return value;
};
export async function runPickup({admin,prepared,certificate,until,mark,stop,open,
    root,issueMcpSession,mcpSummary,activate}) {
  async function scenario(name,{skipApproval=false,accept=true,received=false,allowed=0,
      requests=1,attempts=1,onChallenge=challenge,onCollect=collect}={}) {
    mark(name);
    const ctx={starts:0,calls:0};
    // The HTTPS handler hides internal failures. Surface harness errors separately.
    let failure;
    const guard = handler => async input => {
      try { return await handler(input); }
      catch (err) { failure ??=err; return "denied"; }
    };
    const result=await prepared(async (id,v,uid)=>{
      assert.equal(await enqueue(id),"queued");
      const original=await certificate(id);
      if (accept) assert.equal(await acceptResult(id),"issued");
      Object.assign(ctx,{id,v,uid,original});
    },3600000,{
      issuer:root.der,skipApproval,
      challenge:guard(async input=>{
        ctx.starts++;
        ctx.challenge=await onChallenge(input,ctx);
        if (skipApproval || !accept) assert.equal(ctx.challenge,"denied");
        else assert(ctx.challenge.nonce);
        return ctx.challenge;
      }),
      collect:guard(async input=>{
        ctx.calls++;
        const out=await onCollect(input,ctx);
        if (!allowed) assert.equal(out,"denied");
        return out;
      })
    });
    if (failure) throw failure;
    assert.equal(ctx.starts,requests);
    assert.equal(ctx.calls,attempts);
    assert.equal(result.received,received);
    const [counts]=await admin`SELECT count(c.consumed)::int AS used,count(r.allowed_at)::int AS allowed
        FROM pickup.challenges c LEFT JOIN pickup.releases r ON r.challenge_id=c.id
        WHERE c.request_id=${result.id}`;
    assert.equal(counts.used,allowed);
    assert.equal(counts.allowed,allowed);
    return ctx;
  }

  await scenario("C1-00 before approval",{skipApproval:true,attempts:0});
  const ok=await scenario("C1-01 original device only, one concurrent winner, no replay",{
    received:true,allowed:1,
    async onChallenge(input) {
      await denied(challenge({...input,ticket:[...randomBytes(32)]}));
      await denied(challenge({...input,installation:randomUUID()}));
      await denied(challenge({...input,code:"unused"}));
      const c=one(await Promise.all([challenge(input),challenge(input)]));
      assert.equal(c.nonce.length,32);
      assert(c.deadline>Date.now() && c.deadline<=Date.now()+60000);
      return c;
    },
    async onCollect(input,{original}) {
      await denied(collect({...input,installation:randomUUID()}));
      await denied(collect({...input,nonce:[...randomBytes(32)]}));
      const out=one(await Promise.all([collect(input),collect(input)]));
      assert(Buffer.from(out.der).equals(original.der));
      await denied(collect(input));
      return out;
    }
  });
  await denied(activate(ok.id,{}));
  const peer={peerHash:ok.v.peer,leafHash:ok.original.leaf,expiresAtMs:ok.v.expires,isOpen:()=>true};
  assert.equal((await issueMcpSession(peer)).status,403);
  assert.equal((await mcpSummary({...peer,token:"dorack_mcp_"+randomBytes(32).toString("base64url")})).status,403);

  await scenario("C1-02 lost reply, fresh proof, identical original",{
    received:true,allowed:2,requests:2,attempts:2,
    async onCollect(input,ctx) {
      if (ctx.first) {
        assert(!Buffer.from(input.nonce).equals(Buffer.from(ctx.first.nonce)));
        await denied(collect({...input,signature:ctx.first.signature}));
      }
      const out=await collect(input);
      assert(Buffer.from(out.der).equals(ctx.original.der));
      if (ctx.first) return out;
      ctx.first=input;
      return "drop-reply";
    }
  });
  await scenario("C1-03 device rejects altered DER even after release",{
    allowed:1,
    async onCollect(input) {
      const out=await collect(input);
      out.der[out.der.length-1]^=1;
      return out;
    }
  });
  await scenario("C1-04 different P-256 key and attempt ceiling",{
    async onCollect(input,ctx) {
      const {privateKey}=generateKeyPairSync("ec",{namedCurve:"prime256v1"});
      const signature=[...sign("sha256",transcript(ctx.challenge),privateKey)];
      for(let i=0;i<5;i++) await denied(collect({...input,signature}));
      await denied(collect(input));
      const [row]=await admin`SELECT attempts FROM pickup.challenges WHERE request_id=${ctx.id}`;
      assert.equal(row.attempts,5);
      return "denied";
    }
  });
  await scenario("C1-05 expired nonce, replacement and per-request ceiling",{
    async onChallenge(input,ctx) {
      ctx.request=input;
      for(let i=0;i<4;i++) {
        assert((await challenge(input)).nonce);
        await admin`UPDATE pickup.challenges SET deadline_ms=1 WHERE request_id=${input.id}`;
      }
      return challenge(input);
    },
    async onCollect(input,ctx) {
      await admin`UPDATE pickup.challenges SET deadline_ms=1 WHERE request_id=${input.id}`;
      await denied(challenge(ctx.request));
      return collect(input);
    }
  });
  await scenario("C1-06 failed audit rolls back consumption",{
    async onCollect(input) {
      await admin`ALTER TABLE pickup.releases ADD CONSTRAINT fail_release CHECK(false) NOT VALID`;
      try { assert.equal(await collect(input),"unknown"); }
      finally { await admin`ALTER TABLE pickup.releases DROP CONSTRAINT fail_release`; }
      return "denied";
    }
  });
  await scenario("C1-07 archived target after challenge",{
    async onCollect(input,{uid}) {
      await admin`UPDATE inventory.nodes SET archived_at=clock_timestamp() WHERE uid=${uid}`;
      return collect(input);
    }
  });
  await scenario("C1-08 device refuses substituted issuer before signing",{
    attempts:0,
    async onChallenge(input) {
      const c=await challenge(input);
      c.issuer[0]^=1;
      return c;
    }
  });
  await scenario("C1-09 signing ledger alone cannot authorize delivery",{accept:false,attempts:0});
  await scenario("C1-10 emergency stop while recording release",{
    async onCollect(input) {
      let pending;
      await admin.begin(async tx=>{
        await tx`LOCK TABLE pickup.releases IN ACCESS EXCLUSIVE MODE`;
        pending=collect(input);
        await until(async ()=>{
          await tx`SELECT pg_stat_clear_snapshot()`;
          return (await tx`SELECT 1 FROM pg_stat_activity WHERE usename='registration_app'
            AND wait_event_type='Lock' AND query ILIKE '%INSERT INTO pickup.releases%'`).length;
        });
        await stop(tx);
      });
      await denied(pending);
      await open();
      await denied(collect(input));
      return "denied";
    }
  });
  assert.equal((await admin`SELECT 1 FROM signing.results`).length,10);
  assert.equal((await admin`SELECT 1 FROM signing.reservations`).length,10);
  assert.equal((await admin`SELECT 1 FROM enrollment.jobs WHERE connection_id IS NOT NULL`).length,0);
  assert.equal((await admin`SELECT 1 FROM auth.mcp_connections`).length,0);
  assert.equal((await admin`SELECT 1 FROM auth.mcp_sessions`).length,0);
  assert.equal((await admin`SELECT 1 FROM auth.mcp_reads WHERE reason='ok'`).length,0);
  console.log("ok: C1-00..10 isolated pickup only, no activation, sessions or successful reads");
}
