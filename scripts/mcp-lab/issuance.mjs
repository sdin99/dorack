// Disposable issuer labs only. No device keys or transport operations.
import { execFile } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { sql } from "drizzle-orm";
import { transaction, job, finish, audit, requireThat, admin } from "./registration.mjs";

if (process.env.MCP_ISSUER_TEST !== "1" || process.env.MCP_PROOF_TEST !== "1" ||
    process.env.POSTGRES_USERNAME !== "registration_app") throw Error("Issuer lab only");
const hash = input => createHash("sha256").update(input).digest("hex");

// Fixed domain, canonical UUIDs and lower-case hex, base-10 timestamps.
// Server, SQL claim and Rust signer all independently check this commitment.
function binding(r) {
  return hash(["dorack/issue/v1",r.installation,r.id,r.approved_scope,r.csr_hash,r.peer,
    r.proof_version,r.issuance_version,r.issuer_hash,r.generation,r.epoch,
    new Date(r.deadline).getTime(),r.expires].join("|"));
}

function check(input) {
  return new Promise(resolve => {
    const child = execFile("/usr/local/bin/dorack-proof", ["check"],
      { env:{}, timeout:2500, maxBuffer:128 },
      (err, out, logs) => resolve(!err && !out && !logs));
    child.stdin.on("error", () => resolve(false));
    child.stdin.end(JSON.stringify(input));
  });
}

export async function validateRoot(der) {
  if (!await check({ca:[...der]})) return null;
  const ca = new X509Certificate(der);
  if (!ca.ca || !ca.verify(ca.publicKey)) return null;
  return { fingerprint:hash(der), expires:ca.validToDate.getTime()/1000 };
}

// The caller supplies only a request ID. All sensitive facts come from the
// same locked, approved registration. Never hold locks while waiting for Rust.
export function enqueue(id) {
  return transaction(async tx => {
    const r = await job(tx,id);
    requireThat(!r.leaf && r.issuance_version === 1);
    const [row] = await tx.execute(sql`INSERT INTO signing.queue(request_id,digest,versions)
      VALUES (${id},${binding(r)},${r.versions}) ON CONFLICT DO NOTHING RETURNING request_id`);
    requireThat(row);
    await finish(tx,r);
    return "queued";
  });
}

async function result(tx,id) {
  const [row] = await tx.execute(sql`SELECT q.digest, q.versions, a.issuer, a.serial, a.start_sec,
    encode(s.der,'hex') AS der, s.leaf, encode(c.der,'hex') AS ca
    FROM signing.queue q JOIN signing.reservations a USING(request_id)
    JOIN signing.results s USING(request_id) JOIN signing.root c ON c.fingerprint = a.issuer
    WHERE q.request_id = ${id}`);
  return row;
}

// Only the internal pickup service may consume this snapshot. Recheck it
// under the job lock after verifying the fresh device proof.
export async function accepted(tx,id) {
  requireThat(process.env.MCP_PICKUP_TEST === "1");
  const r = await job(tx,id);
  const row = await result(tx,id);
  requireThat(r.leaf && row && row.digest === binding(r) && row.versions === r.versions &&
    row.issuer === r.issuer_hash &&
    row.leaf === r.leaf && hash(Buffer.from(row.der,"hex")) === r.leaf &&
    hash(Buffer.from(row.ca,"hex")) === r.issuer_hash);
  const [issued] = await tx.execute(sql`SELECT 1 FROM enrollment.audit WHERE event='issued'
    AND subject=${id} AND actor=${r.owner_id}`);
  requireThat(issued);
  return {r,row};
}

// Recovery never takes a reservation, signs, replays approval or releases DER.
// A missing row is meaningful only after a successful read. Database errors
// propagate as "unknown" via transaction(), including a lost commit response.
function recoveryState(cookie, id) {
  return transaction(async tx => {
    const owner = await admin(tx,cookie);
    const r = await job(tx,id);
    requireThat(owner.actor === r.owner_id && owner.session === r.session_hash);
    const [q] = await tx.execute(sql`SELECT q.digest, q.versions, q.until_at > clock_timestamp() AS fresh,
      a.issuer, s.leaf,
      EXISTS (SELECT FROM enrollment.audit WHERE event='issued' AND subject=q.request_id
        AND actor=${owner.actor}) AS audited
      FROM signing.queue q LEFT JOIN signing.reservations a USING(request_id)
      LEFT JOIN signing.results s USING(request_id) WHERE q.request_id=${id}`);
    await finish(tx,r);
    if (!q) {
      requireThat(!r.leaf);
      return "unqueued";
    }
    requireThat(q.digest === binding(r) && q.versions === r.versions);
    if (q.issuer) requireThat(q.issuer === r.issuer_hash);
    if (r.leaf) {
      requireThat(q.audited && q.leaf === r.leaf);
      return "issued";
    }
    requireThat(!q.audited);
    if (q.leaf) return "verify";
    if (q.issuer) return "reserved";
    return q.fresh ? "queued" : "expired";
  });
}

export async function recover(cookie, id) {
  const state = await recoveryState(cookie,id);
  if (state !== "verify") return state;
  const outcome = await acceptResult(id);
  if (outcome !== "denied") return outcome;
  // Another verifier may have committed first. Never repeat acceptance.
  const current = await recoveryState(cookie,id);
  return current === "issued" || current === "unknown" ? current : "denied";
}

export async function acceptResult(id) {
  const snap = await transaction(async tx => {
    const r = await job(tx,id);
    const row = await result(tx,id);
    requireThat(!r.leaf && row && row.digest === binding(r) && row.issuer === r.issuer_hash);
    return { row, expected:{ serial:row.serial, peer:r.peer, start:Number(row.start_sec), end:r.expires/1000 } };
  });
  if (typeof snap !== "object") return snap;
  const { row, expected } = snap;
  const ca = Buffer.from(row.ca,"hex"), der = Buffer.from(row.der,"hex");
  if (hash(der)!==row.leaf || hash(ca)!==row.issuer ||
      !await check({ca:[...ca],der:[...der],expected})) return "denied";
  const cert = new X509Certificate(der), root = new X509Certificate(ca);
  if (!cert.checkIssued(root) || !cert.verify(root.publicKey) ||
      hash(cert.publicKey.export({format:"der",type:"spki"})) !== expected.peer) return "denied";
  return transaction(async tx => {
    const r = await job(tx,id);
    const live = await result(tx,id);
    requireThat(!r.leaf && live && live.digest === binding(r) && live.digest === row.digest &&
      live.leaf === row.leaf && live.serial === row.serial && live.issuer === r.issuer_hash &&
      live.start_sec === row.start_sec);
    await tx.execute(sql`UPDATE enrollment.jobs SET leaf=${row.leaf} WHERE request_id=${id}`);
    await audit(tx,"issued",id,r.owner_id);
    await finish(tx,r);
    return "issued";
  });
}
