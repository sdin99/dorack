// 05-A4-1. Only loaded in the disposable PostgreSQL lab. No listener,
// certificate signer, device secret or production migration.
import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "./dist/db/index.js";
import { lockSessionOwner } from "./dist/lib/session.js";
import { summaryAccess, summaryDigest } from "./dist/lib/summary-access.js";
import { collectorPolicy } from "./dist/lib/node-write.js";
import { readStatusSummary, SUMMARY_POLICY_VERSION, SUMMARY_SCOPE, uidPattern } from "./dist/lib/status-summary.js";

if (process.env.SUMMARY_TEST !== "disposable" || process.env.POSTGRES_HOST !== "postgres" ||
    process.env.POSTGRES_DB !== "summary_c1_test" || process.env.DORACK_SUMMARY_API_ENABLED !== "false") {
  throw Error("Disposable permissions project required");
}

const hash = (...fields) => summaryDigest(JSON.stringify(fields));
const secret = () => randomBytes(32).toString("hex");
const digest = /^[0-9a-f]{64}$/;
const uuidArray = ids => sql`ARRAY[${sql.join(ids.map(id => sql`${id}::uuid`), sql`,`)}]`;
class Denied extends Error {}
function requireThat(ok) { if (!ok) throw new Denied(); }

// An intentionally separate result for unknown commit outcome / database errors.
// No exception text, token, device data or SQL escapes the lab boundary.
async function transaction(fn) {
  try { return await db.transaction(fn); }
  catch (err) { return err instanceof Denied ? "denied" : "unknown"; }
}

// The device must never carry the browser cookie. Store the same irreversible
// session reference as auth.sessions for server-side checks during completion.
function sessionRef(cookie) {
  return createHash("sha256").update(cookie + process.env.DORACK_AUTH_SECRET).digest("hex");
}
async function admin(tx, cookie) {
  const actor = await lockSessionOwner(tx, cookie);
  requireThat(actor);
  return { actor, session: sessionRef(cookie) };
}

async function gate(tx, lock = false) {
  const [row] = await tx.execute(sql`SELECT installation, registration_locked AS locked,
    registration_epoch AS epoch, stop_generation AS generation
    FROM auth.summary_control WHERE id = 1 ${lock ? sql`FOR SHARE` : sql``}`);
  requireThat(row);
  return row;
}
const identity = r => [r.installation, r.generation, r.epoch];
const matches = (r, g) => !g.locked && r.installation === g.installation &&
  r.generation === g.generation && r.epoch === g.epoch;

// Only shared by the two isolated registration labs. The proof database
// additionally requires immutable CSR evidence on every request.
const proofLab = process.env.MCP_PROOF_TEST === "1";
const issuerLab = proofLab && process.env.MCP_ISSUER_TEST === "1";
function registrationCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join("");
}
export { gate, matches, transaction, requireThat, registrationCode, hash, job, finish, audit, admin };

async function audit(tx, event, subject, actor) {
  await tx.execute(sql`INSERT INTO enrollment.audit(event,subject,actor) VALUES (${event},${subject},${actor})`);
}

// Synthetic successful reauthentication event, bound to exactly one operation.
// The lab calls this explicitly. No password or passkey verification is claimed.
export function mockReauth(cookie, operation, proof) {
  return hash("step-up", sessionRef(cookie), operation, proof);
}

async function review(tx, owner, proof, op, auth) {
  requireThat(digest.test(proof) && auth === mockReauth(owner.cookie, op, proof));
  const [v] = await tx.execute(sql`SELECT *, array_to_json(node_uids)::text AS ids
    FROM enrollment.reviews WHERE proof = ${hash("proof", proof)}
      AND actor = ${owner.actor} AND session_hash = ${owner.session} AND operation = ${op}
      AND used IS NULL AND deadline > clock_timestamp() FOR UPDATE`);
  requireThat(v);
  return v;
}
async function consume(tx, v) {
  const [used] = await tx.execute(sql`UPDATE enrollment.reviews SET used = clock_timestamp()
    WHERE proof = ${v.proof} AND used IS NULL AND deadline > clock_timestamp()
      AND EXISTS (SELECT FROM auth.sessions WHERE token_hash = ${v.session_hash}
        AND user_id = ${v.actor} AND expires_at > clock_timestamp()) RETURNING 1`);
  requireThat(used);
}

export function previewUnlock(cookie) {
  return transaction(async tx => {
    const { actor, session } = await admin(tx, cookie);
    const g = await gate(tx);
    requireThat(g.locked);
    const proof = secret();
    await tx.execute(sql`INSERT INTO enrollment.reviews(proof,actor,session_hash,operation,binding,deadline)
      VALUES (${hash("proof", proof)},${actor},${session},'unlock',
        ${hash("unlock", ...identity(g))},clock_timestamp() + interval '10 minutes')`);
    return proof;
  });
}

export function unlock(cookie, proof, auth) {
  return transaction(async tx => {
    const owner = await admin(tx, cookie);
    const v = await review(tx, { ...owner, cookie }, proof, "unlock", auth);
    const g = await gate(tx);
    requireThat(g.locked && v.binding === hash("unlock", ...identity(g)));
    await audit(tx, "unlocked", randomUUID(), owner.actor);
    const [opened] = await tx.execute(sql`UPDATE auth.summary_control SET registration_locked = false,
      registration_epoch = registration_epoch + 1 WHERE id = 1 AND registration_locked
      AND installation = ${g.installation} AND stop_generation = ${g.generation}
      AND registration_epoch = ${g.epoch} RETURNING 1`);
    requireThat(opened);
    await consume(tx, v);
    return "opened";
  });
}

// Inputs here stand in for a verified device request. The code only locates
// and claims a request for an authenticated admin. It cannot authorize a grant.
export function request(installation, peer) {
  return transaction(async tx => {
    requireThat(!proofLab);
    const g = await gate(tx);
    requireThat(!g.locked && installation === g.installation && digest.test(peer));
    const code = registrationCode();
    const id = randomUUID();
    const [created] = await tx.execute(sql`INSERT INTO enrollment.requests
      (id,installation,peer,code_hash,generation,epoch)
      VALUES (${id},${installation},${peer},${hash("code", id, code)},${g.generation},${g.epoch})
      ON CONFLICT (peer) DO NOTHING RETURNING id`);
    requireThat(created && matches(g, await gate(tx, true)));
    return { id, code };
  });
}

export function claim(cookie, id, code) {
  return transaction(async tx => {
    const { actor, session } = await admin(tx, cookie);
    const [r] = await tx.execute(sql`SELECT * FROM enrollment.requests WHERE id = ${id}
      AND owner_id IS NULL AND attempts < 5 AND deadline > clock_timestamp() FOR UPDATE`);
    requireThat(r && matches(r, await gate(tx)));
    if (r.code_hash !== hash("code", id, code)) {
      await tx.execute(sql`UPDATE enrollment.requests SET attempts = attempts + 1 WHERE id = ${id}`);
      return "denied"; // commit the failed-attempt counter
    }
    await tx.execute(sql`UPDATE enrollment.requests SET owner_id = ${actor}, session_hash = ${session}
      WHERE id = ${id}`);
    return "claimed";
  });
}

async function pending(tx, owner, id) {
  const [r] = await tx.execute(sql`SELECT * FROM enrollment.requests WHERE id = ${id}
    AND owner_id = ${owner.actor} AND session_hash = ${owner.session} AND consumed IS NULL
    AND deadline > clock_timestamp() FOR UPDATE`);
  requireThat(r && matches(r, await gate(tx)));
  return r;
}

// Existing readers lock the issuer and active inventory in UID order. Lock
// the same targets' version rows next, before reading the overlap sets.
async function scope(tx, r, ids, expires, includeCounts) {
  const grant = { id: r.id, issuerId: r.owner_id, nodeUids: ids, expiresAtMs: expires,
    policyVersion: SUMMARY_POLICY_VERSION, scope: SUMMARY_SCOPE, state: "active" };
  const access = await summaryAccess(tx, grant);
  requireThat(access.issuer?.readableUids.size === ids.length);
  const uids = uuidArray(ids);
  const versions = await tx.execute(sql`SELECT uid, version FROM enrollment.targets
    WHERE uid = ANY(${uids}) ORDER BY uid FOR UPDATE`);
  requireThat(versions.length === ids.length);
  const overlaps = await tx.execute(sql`SELECT kind, id, uid FROM (
    SELECT 'mcp' AS kind, id, unnest(node_uids) AS uid FROM auth.mcp_connections
      WHERE revoked_at IS NULL AND suspended_at IS NULL AND expires_at > clock_timestamp()
        AND node_uids && ${uids}
    UNION ALL
    SELECT 'key', id, unnest(node_uids) FROM auth.summary_keys WHERE issued_at IS NOT NULL
      AND revoked_at IS NULL AND suspended_at IS NULL AND expires_at > clock_timestamp()
      AND node_uids && ${uids}
  ) all_targets WHERE uid = ANY(${uids}) ORDER BY kind, id, uid`);
  const count = kind => new Set(overlaps.filter(o => o.kind === kind).map(o => o.uid)).size;
  const evidence = [];
  if (proofLab) {
    const [policy] = await tx.execute(sql`SELECT * FROM enrollment.proof_policy WHERE id = 1 FOR SHARE`);
    requireThat(policy && policy.issuer_hash === r.issuer_hash && policy.issuance_version === r.issuance_version &&
      r.proof_version === 1 && digest.test(r.csr_hash));
    if (issuerLab) requireThat(expires % 1000 === 0 && expires <= Number(policy.expires_sec) * 1000);
    evidence.push(r.proof_version, r.csr_hash, r.issuance_version, r.issuer_hash);
  }
  const scopeHash = hash("register", r.id, ...identity(r), r.peer, ...evidence, r.owner_id, r.session_hash,
    grant.scope, grant.policyVersion, expires, versions.map(v => [v.uid, v.version]),
    overlaps.map(o => [o.kind, o.id, o.uid]));
  if (!includeCounts) return { scopeHash, versions: versions.map(row => row.version).join(",") };
  const result = await readStatusSummary(tx, async () => access, collectorPolicy);
  requireThat(result.ok);
  return { scopeHash, binding: hash(scopeHash, result.summary), summary: result.summary,
    ...(process.env.MCP_COMPLETION_TEST === "1" && {
      versions: versions.map(v => v.version).join(","),
      overlaps: overlaps.map(o => [o.kind, o.id, o.uid])
    }),
    mcp: count("mcp"), keys: count("key"), single: ids.length === 1 };
}

export function preview(cookie, id, uids, expires) {
  return transaction(async tx => {
    requireThat(Array.isArray(uids) && uids.length && uids.length <= 10000 &&
      uids.every(uid => typeof uid === "string" && uidPattern.test(uid)) &&
      new Set(uids).size === uids.length && Number.isSafeInteger(expires));
    const ids = [...uids].sort();
    const r = await pending(tx, await admin(tx, cookie), id);
    const requestedExpires = expires;
    if (issuerLab) {
      const [policy] = await tx.execute(sql`SELECT expires_sec FROM enrollment.proof_policy WHERE id=1`);
      requireThat(policy);
      expires = Math.min(Math.floor(expires / 1000), Number(policy.expires_sec),
        Math.floor((Date.now() + 30 * 86400000) / 1000)) * 1000;
    }
    const snap = await scope(tx, r, ids, expires, true);
    const proof = secret();
    const [created] = await tx.execute(sql`INSERT INTO enrollment.reviews
      (proof,request_id,actor,session_hash,operation,binding,node_uids,expires_ms,deadline)
      SELECT ${hash("proof", proof)},id,owner_id,session_hash,'register',${snap.binding},
        ${uuidArray(ids)},${expires},least(deadline,to_timestamp(${expires} / 1000.0))
      FROM enrollment.requests WHERE id = ${id} AND deadline > clock_timestamp()
        AND to_timestamp(${expires} / 1000.0) BETWEEN clock_timestamp() AND clock_timestamp() + interval '720 hours'
      RETURNING 1`);
    requireThat(created && matches(r, await gate(tx, true)));
    return { proof, peer: r.peer, installation: r.installation, ids, expires,
      ...(issuerLab && { requestedExpires }),
      ...(proofLab && { csrHash: r.csr_hash, issuerHash: r.issuer_hash, issuanceVersion: r.issuance_version }),
      summary: snap.summary, mcp: snap.mcp, keys: snap.keys, single: snap.single };
  });
}

export function approve(cookie, proof, auth, consent) {
  return transaction(async tx => {
    const owner = await admin(tx, cookie);
    const v = await review(tx, { ...owner, cookie }, proof, "register", auth);
    const r = await pending(tx, owner, v.request_id);
    const ids = JSON.parse(v.ids);
    const current = await scope(tx, r, ids, Number(v.expires_ms), true);
    if (current.binding !== v.binding) {
      // Invalidate only this tab's proof. A newer preview may already have
      // the current counts and must not be locked or expired by this tab.
      await tx.execute(sql`UPDATE enrollment.reviews SET deadline = clock_timestamp()
        WHERE proof = ${v.proof} AND used IS NULL`);
      return "denied";
    }
    requireThat(consent?.scope === true && (!current.single || consent.single === true) &&
      (!(current.keys || current.mcp) || consent.overlap === true));
    const [won] = await tx.execute(sql`UPDATE enrollment.requests SET consumed = clock_timestamp()
      WHERE id = ${r.id} AND consumed IS NULL AND deadline > clock_timestamp() RETURNING id`);
    requireThat(won);
    await tx.execute(sql`INSERT INTO enrollment.jobs(request_id,proof,approved_scope)
      VALUES (${r.id},${v.proof},${current.scopeHash})`);
    if (process.env.MCP_COMPLETION_TEST === "1") {
      await tx.execute(sql`SELECT completion.freeze(${r.id},${current.versions},
        ${JSON.stringify(current.overlaps)}::jsonb,${SUMMARY_POLICY_VERSION},${SUMMARY_SCOPE})`);
    }
    await audit(tx, "approved", r.id, owner.actor);
    // No shared gate lock while waiting for the audit sink.
    requireThat(matches(r, await gate(tx, true)));
    await consume(tx, v);
    return "approved";
  });
}

// A lost reply is resolved by status, never by replaying the approval.
export function inspect(cookie, id) {
  return transaction(async tx => {
    const owner = await admin(tx, cookie);
    const [row] = await tx.execute(sql`SELECT r.*, j.connection_id, j.leaf,
      r.deadline <= clock_timestamp() AS expired FROM enrollment.requests r
      LEFT JOIN enrollment.jobs j ON j.request_id = r.id WHERE r.id = ${id}
      AND owner_id = ${owner.actor} AND session_hash = ${owner.session}`);
    requireThat(row);
    // This reports completion, never ongoing authorization to read.
    if (row.connection_id) return "completed";
    if (row.expired || !matches(row, await gate(tx))) return "invalid";
    if (issuerLab && (await tx.execute(sql`SELECT 1 FROM signing.abandoned WHERE request_id = ${id}`)).length)
      return "invalid";
    if (issuerLab && row.leaf) {
      const checked = await job(tx, id);
      const [accepted] = await tx.execute(sql`SELECT 1 FROM signing.results s
        JOIN enrollment.audit a ON a.subject = s.request_id AND a.event = 'issued'
        WHERE s.request_id = ${id} AND s.leaf = ${checked.leaf}`);
      requireThat(accepted);
      await finish(tx, checked);
    }
    return row.leaf ? "issued" : row.consumed ? "approved" : "pending";
  });
}

async function job(tx, id) {
  const [r] = await tx.execute(sql`SELECT r.*, j.approved_scope, j.leaf, v.expires_ms,
      array_to_json(v.node_uids)::text AS ids
    FROM enrollment.requests r JOIN enrollment.jobs j ON j.request_id = r.id
      JOIN enrollment.reviews v ON v.proof = j.proof AND v.request_id = r.id
    WHERE r.id = ${id} AND j.connection_id IS NULL AND r.consumed IS NOT NULL
      AND v.used IS NOT NULL AND r.deadline > clock_timestamp() FOR UPDATE OF j`);
  requireThat(r && matches(r, await gate(tx)));
  if (issuerLab) {
    const ended = await tx.execute(sql`SELECT 1 FROM signing.abandoned WHERE request_id = ${id}`);
    requireThat(!ended.length);
  }
  const [live] = await tx.execute(sql`SELECT FROM auth.sessions s JOIN auth.users u ON s.user_id = u.id
    WHERE s.user_id = ${r.owner_id} AND s.token_hash = ${r.session_hash}
      AND s.expires_at > clock_timestamp() FOR SHARE`);
  requireThat(live);
  const ids = JSON.parse(r.ids);
  const expires = Number(r.expires_ms);
  const current = await scope(tx, r, ids, expires, false);
  requireThat(current.scopeHash === r.approved_scope);
  return { ...r, ids, expires, versions: current.versions };
}

async function finish(tx, r) {
  requireThat(matches(r, await gate(tx, true)));
  const [live] = await tx.execute(sql`SELECT FROM auth.sessions s JOIN enrollment.requests r
    ON s.token_hash = r.session_hash AND s.user_id = r.owner_id
    WHERE r.id = ${r.id} AND least(s.expires_at, r.deadline,
      to_timestamp(${r.expires} / 1000.0)) > clock_timestamp()`);
  requireThat(live);
}

// No database lock spans the mock signing call. The issuer's unique result
// survives a lost reply, but cannot create an active grant by itself.
export function prepareIssue(id) {
  return transaction(async tx => {
    const r = await job(tx, id);
    await finish(tx, r);
    return { id, binding: r.approved_scope };
  });
}

export function mockSign(ticket) {
  return transaction(async tx => {
    requireThat(!proofLab);
    const [row] = await tx.execute(sql`INSERT INTO enrollment.issued(request_id,binding,leaf)
      VALUES (${ticket.id},${ticket.binding},${secret()})
      ON CONFLICT (request_id) DO UPDATE SET leaf = enrollment.issued.leaf
      WHERE enrollment.issued.binding = excluded.binding RETURNING leaf`);
    requireThat(row);
    return row.leaf;
  });
}

export function collect(id) {
  return transaction(async tx => {
    requireThat(!proofLab);
    const r = await job(tx, id);
    const [stored] = await tx.execute(sql`UPDATE enrollment.jobs j SET leaf = i.leaf
      FROM enrollment.issued i WHERE j.request_id = ${id} AND i.request_id = j.request_id
        AND i.binding = j.approved_scope AND (j.leaf IS NULL OR j.leaf = i.leaf) RETURNING 1`);
    requireThat(stored);
    await finish(tx, r);
    return "issued";
  });
}

// Device identity here is synthetic. Actual proof of possession and TLS
// certificate verification belong to the separate transport experiment.
export function activate(id, device) {
  return transaction(async tx => {
    requireThat(!proofLab);
    const r = await job(tx, id);
    requireThat(r.leaf && r.leaf === device.leaf && r.peer === device.peer &&
      r.installation === device.installation);
    // Lock the issuer's record alongside the approved job. Only persist
    // the leaf from that ledger, never a fingerprint supplied by a client.
    const [grant] = await tx.execute(sql`INSERT INTO auth.mcp_connections
      (issuer_id,peer_hash,leaf_hash,scope,policy_version,node_uids,expires_at,approved_generation)
      SELECT ${r.owner_id},${r.peer},i.leaf,${SUMMARY_SCOPE},${SUMMARY_POLICY_VERSION},
        ${uuidArray(r.ids)},to_timestamp(${r.expires} / 1000.0),${r.generation}
      FROM enrollment.issued i WHERE i.request_id = ${id}
        AND i.binding = ${r.approved_scope} AND i.leaf = ${r.leaf}
      FOR SHARE OF i RETURNING id`);
    requireThat(grant);
    await tx.execute(sql`UPDATE enrollment.jobs SET connection_id = ${grant.id} WHERE request_id = ${id}`);
    await audit(tx, "activated", id, r.owner_id);
    await finish(tx, r);
    return "activated";
  });
}
