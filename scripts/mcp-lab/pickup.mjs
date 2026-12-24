// Isolated device pickup. No activation, session, signing or management route.
import {randomBytes,verify,X509Certificate} from "node:crypto";
import {sql} from "drizzle-orm";
import {transaction,requireThat,finish} from "./registration.mjs";
import {accepted} from "./issuance.mjs";
import {sha,uuid,rawId,bytes,fields} from "./proof.mjs";

if (process.env.MCP_PICKUP_TEST !== "1") throw Error("Pickup lab only");
const valid = (v,names) => fields(v,names) && uuid(v.id) && uuid(v.installation);
const hex = value => Buffer.from(value,"hex");
const millis = sql`floor(extract(epoch FROM clock_timestamp())*1000)::bigint`;

function challengeBody(r,row,nonce,deadline) {
  return {id:r.id,installation:r.installation,peer:[...hex(r.peer)],issuer:[...hex(row.issuer)],
    leaf:[...hex(r.leaf)],nonce:[...nonce],deadline:Number(deadline),start:Number(row.start_sec),
    end:r.expires/1000,serial:row.serial};
}

// Fixed binary layout shared with rust/src/pickup.rs. The device never
// signs an arbitrary caller-supplied message.
export function transcript(c) {
  const times = Buffer.alloc(24);
  [c.deadline,c.start,c.end].forEach((t,i)=>times.writeBigInt64BE(BigInt(t),8*i));
  return Buffer.concat([Buffer.from("dorack/pickup/v1"),rawId(c.installation),rawId(c.id),
    ...[c.peer,c.issuer,c.leaf,c.nonce].map(v=>Buffer.from(v)),times,Buffer.from(c.serial)]);
}

export async function challenge(input) {
  if (!valid(input,["installation","id","ticket"]) || !bytes(input.ticket,32)) return "denied";
  const {id,installation} = input;
  const ticketHash = sha(Buffer.from(input.ticket));
  return transaction(async tx => {
    const [ticket] = await tx.execute(sql`SELECT 1 FROM pickup.tickets WHERE request_id=${id}
      AND ticket_hash=${ticketHash}`);
    requireThat(ticket);
    const {r,row} = await accepted(tx,id);
    requireThat(r.installation===installation);
    // job() serializes this request. The short admission lock bounds total
    // new challenges for this one-installation database.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(52441)`);
    const [quota] = await tx.execute(sql`SELECT
      (SELECT count(*) FROM pickup.challenges WHERE issued>clock_timestamp()-interval '60 seconds')<20
      AND count(*)<5 AND count(*) FILTER (WHERE consumed IS NULL AND deadline_ms>${millis})=0 AS ok
      FROM pickup.challenges WHERE request_id=${id}`);
    requireThat(quota.ok);
    const nonce=randomBytes(32);
    const [c] = await tx.execute(sql`INSERT INTO pickup.challenges(request_id,nonce_hash,leaf,issued,deadline_ms)
      SELECT ${id},${sha(nonce)},${r.leaf},stamp,
        floor(extract(epoch FROM least(stamp+interval '60 seconds',s.expires_at,q.deadline,
          to_timestamp(${r.expires}/1000.0)))*1000)::bigint
      FROM auth.sessions s JOIN enrollment.requests q ON q.session_hash=s.token_hash AND s.user_id=q.owner_id
      CROSS JOIN (SELECT clock_timestamp() AS stamp) t WHERE q.id=${id} RETURNING deadline_ms`);
    requireThat(c);
    await finish(tx,r);
    return challengeBody(r,row,nonce,c.deadline_ms);
  });
}

export async function collect(input) {
  if (!valid(input,["installation","id","nonce","signature"]) ||
      !bytes(input.nonce,32) || !bytes(input.signature,8,72)) return "denied";
  const {id,installation}=input;
  const nonce=Buffer.from(input.nonce),signature=Buffer.from(input.signature);
  const eligible=sql`request_id=${id} AND nonce_hash=${sha(nonce)}
    AND consumed IS NULL AND deadline_ms>${millis}`;
  // Charge even on a wrong signature, but release locks for verification.
  const snap=await transaction(async tx=>{
    const [c]=await tx.execute(sql`UPDATE pickup.challenges SET attempts=attempts+1
      WHERE ${eligible} AND attempts<5 RETURNING id,deadline_ms,leaf`);
    requireThat(c);
    const {r,row}=await accepted(tx,id);
    requireThat(r.installation===installation && r.leaf===c.leaf);
    return {challenge:c.id,der:row.der,body:challengeBody(r,row,nonce,c.deadline_ms)};
  });
  if (typeof snap!=="object") return snap;
  const data=transcript(snap.body);
  try {
    const key=new X509Certificate(hex(snap.der)).publicKey;
    if (sha(key.export({format:"der",type:"spki"}))!==Buffer.from(snap.body.peer).toString("hex") ||
        !verify("sha256",data,key,signature)) return "denied";
  } catch { return "denied"; }
  return transaction(async tx=>{
    const [won]=await tx.execute(sql`UPDATE pickup.challenges SET consumed=clock_timestamp()
      WHERE id=${snap.challenge} AND ${eligible} RETURNING deadline_ms,leaf`);
    requireThat(won);
    const {r,row}=await accepted(tx,id);
    requireThat(won.leaf===r.leaf && row.der===snap.der &&
      transcript(challengeBody(r,row,nonce,won.deadline_ms)).equals(data));
    await tx.execute(sql`INSERT INTO pickup.releases(challenge_id) VALUES(${snap.challenge})`);
    await finish(tx,r);
    const [live]=await tx.execute(sql`SELECT ${millis}<${won.deadline_ms}::bigint AS ok`);
    requireThat(live.ok);
    return {der:[...hex(row.der)]};
  });
}
