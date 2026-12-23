// -IssuerOnly. The privileged harness provisions fixtures and injects faults.
// Registration modules load only after switching to the restricted app login.
import assert from "node:assert/strict";
import { randomUUID, randomBytes, createHash, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { request } from "node:https";
import { setTimeout as delay } from "node:timers/promises";
import postgres from "postgres";

assert.equal(process.env.MCP_ISSUER_TEST,"1");
assert.equal(process.env.SUMMARY_TEST,"disposable");
assert.equal(process.env.POSTGRES_HOST,"postgres");
assert.equal(process.env.POSTGRES_DB,"summary_c1_test");
assert.equal(process.env.POSTGRES_USERNAME,"lab");
const fixtureLogin = { host:"postgres", database:"summary_c1_test", username:"lab",
  password:process.env.POSTGRES_PASSWORD, onnotice(){} };
const admin = postgres({...fixtureLogin,max:1});
const digest = bytes => createHash("sha256").update(bytes).digest("hex");
const secret = () => randomBytes(32).toString("hex");
let phase = "setup";
function mark(label) { phase = label; console.log("test:",label); }
async function until(fn) {
  const deadline = Date.now()+6000;
  do {
    const value = await fn();
    if (value) return value;
    await delay(30);
  } while (Date.now()<deadline);
  throw Error("Lab timeout");
}
const denied = async attempt => assert.equal(await attempt,"denied");
// Independent P-256 fixture only. No handshake with the newly issued leaf.
async function checkTls(pki) {
  const {listenMcp} = await import("./dist/lib/mcp-transport.js");
  const hostname = "mcp.example.com";
  const service = await listenMcp({hostname,...pki.server,clientCa:pki.clientCa});
  try {
    const fixture = new X509Certificate(pki.tlsFixture.cert);
    assert.equal(fixture.publicKey.asymmetricKeyDetails.namedCurve,"prime256v1");
    const response = await new Promise((resolve,reject) => {
      const req = request({host:"127.0.0.1",port:service.port,servername:hostname,
        agent:false, ca:pki.serverCa, ...pki.tlsFixture, method:"POST",path:"/internal/mcp/v1/session",
        minVersion:"TLSv1.3", headers:{host:hostname+":"+service.port,"content-length":"0",connection:"close"}},
        res => {
          resolve([res.socket.authorized,res.socket.getProtocol(),res.statusCode]);
          res.resume();
        });
      req.setTimeout(3000,()=>req.destroy());
      req.on("error",reject);
      req.end();
    });
    assert.deepEqual(response,[true,"TLSv1.3",403]);
  } finally { await service.close(); }
}
async function run() {
  let source = "";
  for await (const piece of process.stdin) source += piece;
  const pki = JSON.parse(source.replace(/^\uFEFF/,""));
  assert((await admin`SELECT to_regnamespace('auth') IS NULL AS fresh`)[0].fresh);
  execFileSync(process.execPath, ["dist/db/migrate.js"], {stdio:"ignore"});
  for (const file of ["leaf-pin","registration","proof","issuer"]) {
    await admin.unsafe(readFileSync("/test-input/mcp-lab/"+file+".sql","utf8"));
  }
  const firstRead = process.env.MCP_FIRST_READ_TEST === "1";
  const recovery = process.env.MCP_RECOVERY_TEST === "1";
  const pickup = process.env.MCP_PICKUP_TEST === "1";
  assert(!(pickup && recovery));
  if (pickup) await admin.unsafe(readFileSync("/test-input/mcp-lab/pickup.sql","utf8"));
  const completion = process.env.MCP_COMPLETION_TEST === "1";
  if (completion) {
    assert(pickup);
    const schema=readFileSync("/test-input/mcp-lab/completion.sql","utf8");
    try { await admin.unsafe(schema); }
    catch(e) {
      if (e.position) mark("setup completion.sql line "+schema.slice(0,e.position).split("\n").length);
      throw e;
    }
  }
  if (firstRead) {
    assert(completion && process.env.DORACK_HEALTH_ENABLED==="true");
    await admin.unsafe(readFileSync("/test-input/mcp-lab/first-read.sql","utf8"));
  }
  if (recovery) await admin.unsafe(readFileSync("/test-input/mcp-lab/recovery.sql","utf8"));
  mark("I1 non-network issuer, peer-only login and restricted app");
  const password = secret();
  await admin.unsafe("ALTER ROLE registration_app PASSWORD '" + password + "'");
  process.env.POSTGRES_USERNAME="registration_app";
  process.env.POSTGRES_PASSWORD=password;
  const { db } = await import("./dist/db/index.js");
  const { sql } = await import("drizzle-orm");
  assert.equal((await db.execute(sql`SELECT current_user AS actor`))[0].actor,"registration_app");
  for (const stmt of ["SELECT signing.take()", "DELETE FROM signing.results", "SET ROLE lab",
      "SELECT password_hash FROM auth.users", "INSERT INTO auth.sessions DEFAULT VALUES",
      "UPDATE enrollment.jobs SET connection_id = NULL", "INSERT INTO auth.mcp_connections DEFAULT VALUES",
      "UPDATE signing.root SET der=der","INSERT INTO signing.results DEFAULT VALUES"]) {
    await assert.rejects(async () => db.execute(sql.raw(stmt)),e => (e.cause?.code ?? e.code) === "42501");
  }
  const {issueMcpSession} = await import("./dist/lib/mcp-session.js");
  const {mcpSummary} = await import("./dist/lib/mcp-reads.js");
  const {device} = await import("./device.mjs");
  const {claim,preview,approve,inspect,previewUnlock,unlock,mockReauth,activate} = await import("./registration.mjs");
  const {enqueue,acceptResult,validateRoot} = await import("./issuance.mjs");
  const [root] = await until(async () => {
    const rows = await admin`SELECT * FROM signing.root`;
    return rows.length && rows;
  });
  mark("I2 trust one ephemeral issuer before registration");
  const ca = await validateRoot(root.der);
  assert(ca && ca.fingerprint === root.fingerprint);
  assert.equal(await validateRoot(new X509Certificate(pki.clientCa).raw),null);
  assert.equal(await validateRoot(new X509Certificate(pki.server.cert).raw),null);
  await assert.rejects(admin`INSERT INTO signing.root (id,der) VALUES(1,${root.der})`,{code:"23505"});
  await admin`INSERT INTO enrollment.proof_policy VALUES(1,1,${ca.fingerprint},${ca.expires})`;
  const [{id:actor}] = await admin`INSERT INTO auth.users(username,password_hash)
    VALUES ('issue-review',${secret()}) RETURNING id`;
  const [{installation}] = await admin`SELECT installation FROM auth.summary_control`;
  // The fixture owner creates the test login. Registration cannot mint one.
  const cookie = secret();
  await admin`INSERT INTO auth.sessions(user_id,token_hash,expires_at)
    VALUES(${actor},${digest(cookie+process.env.DORACK_AUTH_SECRET)},now()+interval '1 hour')`;
  const open = async () => {
    const proof = await previewUnlock(cookie);
    assert.equal(await unlock(cookie,proof,mockReauth(cookie,"unlock",proof)),"opened");
  };
  const stop = tx => tx`UPDATE auth.summary_control SET paused=true,stopped_by=${actor},
    stopped_at=clock_timestamp(),revision=revision+1 WHERE id=1`;
  const approveOne = (v,overlap=false) => approve(cookie,v.proof,mockReauth(cookie,"register",v.proof),
    {scope:true,single:true,overlap});
  await open();
  const certificate = id => until(async () => (await admin`SELECT * FROM signing.results WHERE request_id=${id}`)[0]);
  async function prepared(callback, duration=3600000, delivery) {
    const [{uid}] = await admin`INSERT INTO inventory.nodes(id,name,type) VALUES
      (${randomUUID()},'issuer-sample','vm') RETURNING uid`;
    const receipt = await device(pki.server,pki.serverCa,installation,async r => {
      await denied(enqueue(r.id));
      assert.equal(await claim(cookie,r.id,r.code),"claimed");
      if (completion && delivery.beforePreview) await delivery.beforePreview(uid,r.id);
      const requested = Date.now()+duration;
      const ids=firstRead ? await delivery.targets(uid) : [uid];
      const v = await preview(cookie,r.id,ids,requested);
      assert(v.proof && v.issuerHash === ca.fingerprint && v.peer === Buffer.from(r.peer).toString("hex"));
      assert.equal(v.requestedExpires,requested);
      assert.equal(v.expires,Math.min(Math.floor(requested/1000),ca.expires)*1000);
      await denied(enqueue(r.id));
      if (delivery?.skipApproval) return;
      assert.equal(await approveOne(v,completion && delivery.consentOverlap===true),"approved");
      assert.equal(await inspect(cookie,r.id),"approved");
      await callback(r.id,v,uid);
    },delivery);
    assert(receipt);
    if (delivery) return receipt;
    return receipt.id;
  }
  if (completion) {
    const runSuite = firstRead ? (await import("./test-mcp-first-read.mjs")).runFirstRead
      : (await import("./test-mcp-completion.mjs")).runCompletion;
    const coordinator = postgres({...fixtureLogin,max:5});
    try {
      return await runSuite({admin:coordinator,db,sql,prepared,certificate,until,mark,stop,open,
        root,pki,actor});
    } finally { await coordinator.end({timeout:2}); }
  }
  if (pickup) {
    const {runPickup} = await import("./test-mcp-pickup.mjs");
    const coordinator = postgres({...fixtureLogin,max:4});
    try {
      return await runPickup({admin:coordinator,prepared,certificate,until,mark,stop,open,
        root,issueMcpSession,mcpSummary,activate});
    } finally { await coordinator.end({timeout:2}); }
  }
  if (recovery) {
    const { runRecovery } = await import("./test-mcp-recovery.mjs");
    const coordinator = postgres({...fixtureLogin,max:4});
    try {
      return await runRecovery({admin:coordinator,db,sql,prepared,certificate,until,mark,cookie,stop,open});
    } finally { await coordinator.end({timeout:2}); }
  }
  mark("I3 real Rust request, exact key, immutable original and one reservation");
  const success = await prepared(async (id,v) => {
    assert.equal(await enqueue(id),"queued");
    await denied(enqueue(id));
    const entry = await certificate(id);
    const x = new X509Certificate(entry.der);
    assert.equal(digest(x.publicKey.export({format:"der",type:"spki"})),v.peer);
    assert.equal(digest(x.raw),entry.leaf);
    assert.equal(x.validToDate.getTime(),v.expires);
    assert(x.verify(new X509Certificate(root.der).publicKey));
    assert(!x.ca && !x.subjectAltName);
    assert.deepEqual(x.keyUsage,["1.3.6.1.5.5.7.3.2"]);
    assert.equal(await inspect(cookie,id),"approved");
    assert.equal(await acceptResult(id),"issued");
    await denied(acceptResult(id));
    assert.equal(await inspect(cookie,id),"issued");
    await denied(activate(id,{}));
    const peer={peerHash:v.peer,leafHash:entry.leaf,expiresAtMs:v.expires,isOpen:()=>true};
    assert.equal((await issueMcpSession(peer)).status,403);
    assert.equal((await mcpSummary({...peer,token:"dorack_mcp_"+randomBytes(32).toString("base64url")})).status,403);
  });
  mark("I4 changed policy, issuer, archived target and wrong commitment");
  await prepared(async (id,v,uid) => {
    await admin`UPDATE enrollment.proof_policy SET issuance_version=2`;
    await denied(enqueue(id));
    await admin`UPDATE enrollment.proof_policy SET issuance_version=1,issuer_hash=${secret()}`;
    await denied(enqueue(id));
    await admin`UPDATE enrollment.proof_policy SET issuer_hash=${ca.fingerprint}`;
    await admin`UPDATE inventory.nodes SET archived_at=now() WHERE uid=${uid}`;
    await denied(enqueue(id));
  });
  const wrong = await prepared(async (id,v,uid) => {
    await admin`INSERT INTO signing.queue(request_id,digest,versions)
      SELECT ${id},${secret()},version::text FROM enrollment.targets WHERE uid=${uid}`;
  });
  mark("I5 approved expiry bounded by CA, registration and session deadlines");
  await prepared(async (id,v) => {
    assert.equal(v.expires,ca.expires*1000);
    assert.equal(await enqueue(id),"queued");
    const entry=await certificate(id);
    assert.equal(new X509Certificate(entry.der).validToDate.getTime(),v.expires);
    assert.equal(await acceptResult(id),"issued");
  },7*86400000);
  await prepared(async id => {
    await admin`UPDATE enrollment.requests SET deadline=now()-interval '1 second' WHERE id=${id}`;
    await denied(enqueue(id));
  });
  mark("I6 server rejects mismatched original and out-of-policy issuer");
  await prepared(async id => {
    assert.equal(await enqueue(id),"queued");
    await certificate(id);
    await admin`UPDATE signing.results SET der=${new X509Certificate(pki.server.cert).raw} WHERE request_id=${id}`;
    await denied(acceptResult(id));
    assert.equal(await inspect(cookie,id),"approved");
  });
  mark("I7 audit failure, archive and emergency stop before collection");
  const stopped = await prepared(async id => {
    await stop(admin);
    await denied(enqueue(id));
    await open();
    await denied(enqueue(id));
  });
  assert.equal((await admin`SELECT 1 FROM signing.queue WHERE request_id=${stopped}`).length,0);
  await prepared(async id => {
    assert.equal(await enqueue(id),"queued");
    await certificate(id);
    await admin`ALTER TABLE enrollment.audit ADD CONSTRAINT reject_issue CHECK (event <> 'issued') NOT VALID`;
    try { assert.equal(await acceptResult(id),"unknown"); }
    finally { await admin`ALTER TABLE enrollment.audit DROP CONSTRAINT reject_issue`; }
    assert.equal(await inspect(cookie,id),"approved");
  });
  await prepared(async (id,v,uid) => {
    assert.equal(await enqueue(id),"queued");
    await certificate(id);
    await admin`UPDATE inventory.nodes SET archived_at=clock_timestamp() WHERE uid=${uid}`;
    await denied(acceptResult(id));
  });
  await prepared(async id => {
    assert.equal(await enqueue(id),"queued");
    await certificate(id);
    let pending;
    await admin.begin(async tx => {
      await tx`LOCK TABLE enrollment.audit IN ACCESS EXCLUSIVE MODE`;
      pending = acceptResult(id);
      await until(async () => {
        await tx`SELECT pg_stat_clear_snapshot()`;
        return (await tx`SELECT 1 FROM pg_stat_activity WHERE usename='registration_app'
          AND wait_event_type='Lock' AND query ILIKE '%INSERT INTO enrollment.audit%'`).length;
      });
      await stop(tx);
    });
    await denied(pending);
    assert.equal((await admin`SELECT leaf FROM enrollment.jobs WHERE request_id=${id}`)[0].leaf,null);
    await denied(acceptResult(id));
    await open();
    await denied(acceptResult(id));
    assert.equal(await inspect(cookie,success),"invalid");
  });
  await prepared(async id => {
    await admin`UPDATE auth.sessions SET expires_at=now()-interval '1 second' WHERE user_id=${actor}`;
    await denied(enqueue(id));
  });
  mark("I8 no certificate delivery, active grant, session or successful read");
  await checkTls(pki);
  assert.equal((await admin`SELECT request_id FROM signing.reservations WHERE request_id=${wrong}`).length,0);
  assert.equal((await admin`SELECT request_id FROM signing.reservations`).length,6);
  assert.equal((await admin`SELECT request_id FROM signing.results`).length,6);
  assert.equal((await admin`SELECT request_id FROM enrollment.jobs WHERE leaf IS NOT NULL`).length,2);
  assert.equal((await admin`SELECT subject FROM enrollment.audit WHERE event='issued'`).length,2);
  const receipts = await admin`SELECT * FROM enrollment.audit WHERE event='issued'`;
  for (const receipt of receipts) {
    assert.deepEqual(Object.keys(receipt).sort(), ["actor","event","occurred_at","subject"]);
    assert.equal(receipt.actor,actor);
  }
  assert.equal((await admin`SELECT id FROM auth.mcp_connections`).length,0);
  assert.equal((await admin`SELECT token_hash FROM auth.mcp_sessions`).length,0);
  assert.equal((await admin`SELECT 1 FROM auth.mcp_reads WHERE reason='ok'`).length,0);
  console.log("ok: I1-I8 isolated device issuance and acceptance only");
}
try { await run(); }
catch(err) {
  console.error(phase,err.name,err.code,err.cause?.code,
    err.stack?.split("\n").filter(s=>s.includes("at ") && /(?:test-mcp-(issuer|recovery|pickup|completion|first-read)|read-recovery)\.mjs/.test(s)).slice(0,4).join(" "));
  process.exitCode=1;
} finally { await admin.end({timeout:2}); }
process.exit(process.exitCode ?? 0);
