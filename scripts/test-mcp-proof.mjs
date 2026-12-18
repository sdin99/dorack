// Only via permissions.ps1 -ProofOnly. Each suite owns a disposable database.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomUUID, randomBytes, sign, X509Certificate } from "node:crypto";
import { readFileSync, mkdtempSync, rmdirSync } from "node:fs";
import { once } from "node:events";
import { spawn, fork } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import postgres from "postgres";
import { runMigrations } from "./dist/db/migrate.js";
import { createSession } from "./dist/lib/session.js";
import { issueMcpSession } from "./dist/lib/mcp-session.js";
import { request, claim, preview, approve, previewUnlock, unlock, mockReauth,
  prepareIssue, mockSign, activate, inspect } from "./registration.mjs";
import { challenge, prove, listen } from "./proof.mjs";

const hash = data => createHash("sha256").update(data).digest();
const hex = data => Buffer.from(data).toString("hex");
const denied = async p => assert.equal(await p, "denied");

if (process.argv[2] === "worker") {
  process.once("message", async input => {
    const result = await prove(input);
    process.send(typeof result === "object" ? "created" : result, () => process.exit(0));
  });
  process.send("ready");
} else {
  await run();
}

async function run() {
  let phase = "setup";
  const mark = name => { phase = name; console.log("test:", name); };
  const sql = postgres({ host: "postgres", database: "summary_c1_test",
    username: process.env.POSTGRES_USERNAME, password: process.env.POSTGRES_PASSWORD, onnotice() {} });
  try {
    let source = "";
    for await (const part of process.stdin) source += part;
    const pki = JSON.parse(source.replace(/^\uFEFF/, ""));
    assert((await sql`SELECT to_regnamespace('auth') IS NULL AS fresh`)[0].fresh);
    await runMigrations();
    for (const file of ["leaf-pin", "registration", "proof"]) {
      await sql.unsafe(readFileSync("/test-input/mcp-lab/" + file + ".sql", "utf8"));
    }
    await tests(sql, pki, mark);
    console.log("ok: device proof, registration approval and isolation");
  } catch (err) {
    console.error(phase, err.name, err.code, err.cause?.code,
      err.stack?.split("\n").filter(s => s.includes("at ") && s.includes("test-mcp-proof.mjs")).slice(0,4));
    process.exitCode = 1;
  } finally {
    await sql.end({ timeout: 2 });
  }
  process.exit(process.exitCode ?? 0);
}

// Only the temporary server trust root, port and installation go to the
// device. Even the registration code comes back on the private UI socket.
async function device(identity, ca, installation, onReceipt) {
  const server = await listen(identity);
  const cwd = mkdtempSync("/tmp/device-");
  let reply = "", output = 0, failure;
  const bootstrap = createServer({ allowHalfOpen: true }, socket => {
    socket.on("data", chunk => reply += chunk);
    socket.on("error", () => {});
    const setup = Buffer.from(JSON.stringify({ port: server.address().port, ca, installation }));
    const size = Buffer.alloc(2);
    size.writeUInt16BE(setup.length);
    socket.write(Buffer.concat([size, setup]));
    socket.on("end", async () => {
      try {
        if (reply) await onReceipt(JSON.parse(reply));
      } catch (err) { failure = err; }
      finally { socket.end(Buffer.of(0)); }
    });
  });
  try {
    bootstrap.listen(cwd + "/device.sock");
    await once(bootstrap, "listening");
    const child = spawn("/usr/local/bin/dorack-proof", ["device"], { cwd, env: {},
      stdio: ["ignore","pipe","pipe"], timeout: 11000 });
    for (const stream of [child.stdout,child.stderr]) stream.on("data", b => output += b.length);
    const [code] = await once(child, "close");
    await new Promise(resolve => bootstrap.close(resolve));
    if (failure) throw failure;
    assert.equal(output, 0);
    assert([0,1].includes(code));
    if (code) { assert(!reply); return null; }
    return JSON.parse(reply);
  } finally {
    if (bootstrap.listening) bootstrap.close();
    server.closeAllConnections();
    server.close();
    rmdirSync(cwd);
  }
}

// Independent synthetic P-256 fixture for negative and concurrency cases.
// It never receives a Rust device key or supplies an approved fingerprint.
function fixture() {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const spki = publicKey.export({ type: "spki", format: "der" });
  const info = Buffer.concat([Buffer.from("30620201003000", "hex"), spki, Buffer.from("a000", "hex")]);
  const sig = sign("sha256", info, privateKey);
  const body = Buffer.concat([info, Buffer.from("300a06082a8648ce3d040302", "hex"),
    Buffer.from([3, sig.length + 1, 0]), sig]);
  const csr = Buffer.concat([Buffer.from([0x30, 0x81, body.length]), body]);
  return { csr, sign: (c, domain = "dorack/enroll/v1", data = csr) => {
    const uuid = v => Buffer.from(v.replaceAll("-", ""), "hex");
    const message = Buffer.concat([Buffer.from(domain), uuid(c.installation), uuid(c.id), hash(data), Buffer.from(c.nonce)]);
    return { ...c, csr: [...data], signature: [...sign("sha256", message, privateKey)] };
  }};
}

async function simultaneous(input) {
  const workers = [1,2].map(() => fork("test-mcp-proof.mjs", ["worker"], { stdio: ["ignore","ignore","ignore","ipc"] }));
  const message = child => once(child, "message", { signal: AbortSignal.timeout(8000) }).then(([v]) => v);
  try {
    await Promise.all(workers.map(message));
    const replies = workers.map(message);
    for (const worker of workers) worker.send(input);
    assert.deepEqual((await Promise.all(replies)).sort(), ["created","denied"]);
  } finally { for (const w of workers) w.kill(); }
}

async function tests(sql, pki, mark) {
  const [{ id: actor }] = await sql`INSERT INTO auth.users (username,password_hash)
    VALUES ('proof-reviewer',${hex(randomBytes(32))}) RETURNING id`;
  const [{ uid }] = await sql`INSERT INTO inventory.nodes(id,name,type)
    VALUES (${randomUUID()},'proof-test','vm') RETURNING uid`;
  const cookie = await createSession(actor);
  const [{ installation }] = await sql`SELECT installation FROM auth.summary_control`;
  const issuer = hex(hash(new X509Certificate(pki.clientCa).raw));
  await sql`INSERT INTO enrollment.proof_policy VALUES (1,1,${issuer})`;
  const start = csr => challenge({ installation, digest: [...hash(csr)] });
  const open = async () => {
    const proof = await previewUnlock(cookie);
    assert.equal(await unlock(cookie, proof, mockReauth(cookie,"unlock",proof)), "opened");
  };
  const count = async () => (await sql`SELECT count(*)::int AS n FROM enrollment.requests`)[0].n;
  const rows = async id => (await sql`SELECT count(*)::int AS n FROM enrollment.requests WHERE id = ${id}`)[0].n;
  const approveOne = v => approve(cookie, v.proof, mockReauth(cookie,"register",v.proof), { scope:true, single:true });
  const stop = () => sql`UPDATE auth.summary_control SET paused = true, stopped_by = ${actor},
    stopped_at = clock_timestamp(), revision = revision + 1 WHERE id = 1`;

  mark("D1 closed by default, TLS trust, hostname and installation");
  await denied(start(randomBytes(32)));
  await open();
  await denied(request(installation, hex(randomBytes(32))));
  assert.equal(await device(pki.wrongName, pki.serverCa, installation), null);
  assert.equal(await device(pki.server, pki.clientCa, installation), null);
  assert.equal(await device(pki.server, pki.serverCa, randomUUID()), null);
  assert.equal((await sql`SELECT id FROM enrollment.challenges`).length, 0);

  mark("D2 Rust CSR and nonce over TLS, claim, policy binding and one approval");
  let stored;
  const r = await device(pki.server, pki.serverCa, installation, reviewDevice);
  assert(r);
  async function reviewDevice(r) {
    assert(r && /^[A-Z2-9]{8}$/.test(r.code));
    [stored] = await sql`SELECT r.*, c.nonce_hash, c.consumed AS proved,
        c.issued = r.started AND r.deadline = c.issued + interval '10 minutes'
        AND c.deadline = c.issued + interval '60 seconds' AS lifetime
      FROM enrollment.requests r JOIN enrollment.challenges c USING(id) WHERE r.id = ${r.id}`;
    assert(stored.proved && stored.lifetime && !stored.consumed);
    assert(stored.code_hash !== r.code && stored.peer === hex(r.peer) && stored.csr_hash === hex(r.digest));
    assert(stored.csr_hash === hex(hash(stored.csr_der)) && stored.issuer_hash === issuer);
    await assert.rejects(sql`UPDATE enrollment.requests SET peer = ${hex(randomBytes(32))} WHERE id = ${r.id}`,{code:"P0001"});
    assert.equal(await claim(cookie,r.id,r.code),"claimed");
    await denied(claim(cookie,r.id,r.code));
    const v = await preview(cookie,r.id,[uid],Date.now()+3600000);
    assert(v.proof && v.peer === hex(r.peer) && v.csrHash === hex(r.digest) && v.issuerHash === issuer);
    await sql`UPDATE enrollment.proof_policy SET issuance_version = 2`;
    await denied(approveOne(v));
    await sql`UPDATE enrollment.proof_policy SET issuance_version = 1, issuer_hash = ${hex(randomBytes(32))}`;
    await denied(approveOne(v));
    await sql`UPDATE enrollment.proof_policy SET issuer_hash = ${issuer}`;
    assert.equal(await approveOne(v), "approved");
    await denied(approveOne(v));
    assert.equal(await inspect(cookie,r.id),"approved");
    const ticket = await prepareIssue(r.id);
    assert(ticket.binding);
    await denied(mockSign(ticket));
    await denied(activate(r.id, r));
    assert.equal((await issueMcpSession({peerHash: stored.peer,leafHash:hex(randomBytes(32)),
      expiresAtMs:Date.now()+60000,isOpen:()=>true})).status,403);
  }

  mark("D3 CSR substitution, purpose, nonce, installation, key and request binding");
  const a = fixture(), b = fixture();
  const c = await start(a.csr), d = await start(a.csr);
  const valid = a.sign(c);
  await denied(claim(cookie,c.id,"AAAAAAAA"));
  await denied(prove({ ...valid, peer: stored.peer }));
  await denied(prove({ ...valid, installation: randomUUID() }));
  await denied(prove({ ...valid, nonce: d.nonce }));
  await denied(prove({ ...valid, csr: [...b.csr] }));
  await denied(prove({ ...valid, signature: a.sign({ ...c, id: d.id }).signature }));
  await denied(prove({ ...valid, signature: a.sign({ ...c, installation: randomUUID() }).signature }));
  await denied(prove({ ...valid, signature: b.sign(c,undefined,a.csr).signature }));
  await denied(prove(a.sign(c,"dorack/receive/v1")));
  await denied(prove({ ...valid, signature: a.sign({ ...c, nonce: d.nonce }).signature }));
  await denied(prove(valid)); // five failed signature verifications exhausted the budget
  for (const bad of [Buffer.from(a.csr), Buffer.concat([a.csr,Buffer.of(0)])]) {
    if (bad.length === a.csr.length) bad[bad.length - 1] ^= 1;
    const invalid = await start(bad);
    await denied(prove(a.sign(invalid,undefined,bad)));
  }
  assert.equal(await count(),1);

  mark("D4 expiry, replay, two independent workers and duplicate key");
  await sql`UPDATE enrollment.challenges SET deadline = now() - interval '1 second' WHERE id = ${d.id}`;
  await denied(prove(a.sign(d)));
  const race = await start(a.csr);
  await simultaneous(a.sign(race));
  assert.equal(await rows(race.id),1);
  await denied(prove(a.sign(race)));
  const duplicate = await start(a.csr);
  await denied(prove(a.sign(duplicate)));
  assert.equal(await rows(duplicate.id),0);
  assert.equal((await sql`SELECT consumed FROM enrollment.challenges WHERE id = ${duplicate.id}`)[0].consumed,null);

  mark("D5 stop during proof commit, no old challenge or approval after unlock");
  const pending = await start(b.csr);
  let attempt;
  await sql.begin(async tx => {
    await tx`LOCK TABLE enrollment.requests IN ACCESS EXCLUSIVE MODE`;
    attempt = prove(b.sign(pending));
    const until = Date.now()+5000;
    while (!(await sql`SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock'
      AND query ILIKE '%INSERT INTO enrollment.requests%'`).length) {
      if (Date.now() > until) throw Error("Barrier timeout");
      await delay(20);
    }
    await stop();
  });
  await denied(attempt);
  await open();
  await denied(prove(b.sign(pending)));
  await denied(prepareIssue(r.id));
  assert.equal(await rows(pending.id),0);
  assert.equal((await sql`SELECT consumed FROM enrollment.challenges WHERE id = ${pending.id}`)[0].consumed,null);
  assert.equal(await count(),2);

  mark("D6 outstanding and rolling admission limits, no issuance or MCP credentials");
  const challengeCount = async () => (await sql`SELECT count(*)::int AS n FROM enrollment.challenges`)[0].n;
  for (let i=0;i<8;i++) assert((await start(randomBytes(32))).id);
  const before = await challengeCount();
  assert(before < 20);
  await denied(start(randomBytes(32)));
  assert.equal(await challengeCount(),before);
  await sql`UPDATE enrollment.challenges SET deadline = now() - interval '1 second' WHERE consumed IS NULL`;
  for (let i=before;i<20;i++) assert((await start(randomBytes(32))).id);
  await denied(start(randomBytes(32)));
  assert.equal(await challengeCount(),20);
  assert.equal((await sql`SELECT request_id FROM enrollment.jobs`).length,1);
  assert.equal((await sql`SELECT request_id FROM enrollment.issued`).length,0);
  assert.equal((await sql`SELECT id FROM auth.mcp_connections`).length,0);
  assert.equal((await sql`SELECT token_hash FROM auth.mcp_sessions`).length,0);
  const audit = await sql`SELECT * FROM enrollment.audit`;
  assert.equal(audit.filter(row => row.event === "approved").length,1);
  for (const privateValue of [cookie,r.code,stored.peer,stored.csr_hash,stored.nonce_hash,uid]) {
    assert(!JSON.stringify(audit).includes(privateValue));
  }
}
