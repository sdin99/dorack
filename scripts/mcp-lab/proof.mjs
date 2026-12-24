// Dedicated loopback test service. No product route, client key, issuer key,
// cookie, approval operation or MCP credentials on this interface.
import { randomUUID, randomBytes, createHash, createPublicKey, verify } from "node:crypto";
import { execFile } from "node:child_process";
import { createServer } from "node:https";
import { sql } from "drizzle-orm";
import { transaction, gate, hash, matches, registrationCode, requireThat } from "./registration.mjs";

if (process.env.MCP_PROOF_TEST !== "1") throw Error("Disposable proof project required");

const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const uuid = v => typeof v === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(v);
const rawId = id => Buffer.from(id.replaceAll("-", ""), "hex");
const bytes = (a, min, max = min) => Array.isArray(a) && a.length >= min && a.length <= max &&
  a.every(n => Number.isInteger(n) && n >= 0 && n <= 255);
const fields = (value, names) => value && typeof value === "object" &&
  Object.keys(value).length === names.length && names.every(k => Object.hasOwn(value, k));

export {sha, uuid, rawId, bytes, fields};

export function challenge(input) {
  return transaction(async tx => {
    requireThat(fields(input, ["installation", "digest"]) && uuid(input.installation) && bytes(input.digest, 32));
    // Serialize only this lab's challenge admission, never a verifier call.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(52421)`);
    const g = await gate(tx);
    requireThat(!g.locked && g.installation === input.installation);
    const [capacity] = await tx.execute(sql`SELECT
        count(*) < 20 AND count(*) FILTER (WHERE consumed IS NULL AND deadline > clock_timestamp()
          AND generation = ${g.generation} AND epoch = ${g.epoch}) < 8 AS ok
      FROM enrollment.challenges WHERE issued > clock_timestamp() - interval '60 seconds'`);
    requireThat(capacity.ok);
    const id = randomUUID(), nonce = randomBytes(32);
    await tx.execute(sql`INSERT INTO enrollment.challenges
      (id,installation,generation,epoch,nonce_hash,csr_hash)
      VALUES (${id},${g.installation},${g.generation},${g.epoch},${sha(nonce)},${Buffer.from(input.digest).toString("hex")})`);
    requireThat(matches(g, await gate(tx, true)));
    return { id, installation: g.installation, nonce: [...nonce] };
  });
}

function verifyCsr(csr) {
  return new Promise(resolve => {
    const child = execFile("/usr/local/bin/dorack-proof", ["verify"],
      { env: {}, timeout: 2500, maxBuffer: 256, encoding: "buffer" },
      (err, der, stderr) => resolve(!err && !stderr.length && der.length === 91 ? der : null));
    child.stdin.on("error", () => resolve(null));
    child.stdin.end(csr);
  });
}

export async function prove(input) {
  if (!fields(input, ["installation","id","csr","signature","nonce"]) ||
      !uuid(input.installation) || !uuid(input.id) || !bytes(input.csr,1,4096) ||
      !bytes(input.signature,8,72) || !bytes(input.nonce,32)) return "denied";
  const { installation, id } = input;
  const csr = Buffer.from(input.csr), nonce = Buffer.from(input.nonce), signature = Buffer.from(input.signature);
  const csrHash = sha(csr), nonceHash = sha(nonce);
  const eligible = sql`id = ${id} AND installation = ${installation} AND nonce_hash = ${nonceHash}
    AND csr_hash = ${csrHash} AND consumed IS NULL AND deadline > clock_timestamp()`;
  // Charge attempts before starting a bounded verifier, even on bad signatures.
  const ticket = await transaction(async tx => {
    const [row] = await tx.execute(sql`UPDATE enrollment.challenges SET attempts = attempts + 1
      WHERE ${eligible} AND attempts < 5 RETURNING installation, generation, epoch`);
    requireThat(row && matches(row, await gate(tx)));
    return row;
  });
  if (typeof ticket !== "object") return ticket;
  const der = await verifyCsr(csr);
  if (!der) return "denied";
  try {
    const key = createPublicKey({ key: der, type: "spki", format: "der" });
    const data = Buffer.concat([Buffer.from("dorack/enroll/v1"), rawId(installation), rawId(id),
      Buffer.from(csrHash, "hex"), nonce]);
    if (!verify("sha256", data, key, signature)) return "denied";
  } catch { return "denied"; }

  return transaction(async tx => {
    const [policy] = await tx.execute(sql`SELECT * FROM enrollment.proof_policy WHERE id = 1 FOR SHARE`);
    requireThat(policy);
    const [won] = await tx.execute(sql`UPDATE enrollment.challenges SET consumed = clock_timestamp()
      WHERE ${eligible} AND generation = ${ticket.generation} AND epoch = ${ticket.epoch}
      RETURNING id`);
    requireThat(won);
    const code = registrationCode();
    const [created] = await tx.execute(sql`INSERT INTO enrollment.requests
      (id, installation, peer, code_hash, generation, epoch, started, deadline,
       proof_version, csr_der, csr_hash, issuer_hash, issuance_version)
      SELECT id, installation, ${sha(der)}, ${hash("code", id, code)}, generation, epoch, issued,
        issued + interval '10 minutes', 1, decode(${csr.toString("hex")},'hex'), csr_hash,
        ${policy.issuer_hash}, ${policy.issuance_version}
      FROM enrollment.challenges WHERE id = ${id}
      ON CONFLICT DO NOTHING RETURNING id`);
    requireThat(created && matches(ticket, await gate(tx, true)));
    const [live] = await tx.execute(sql`SELECT FROM enrollment.challenges
      WHERE id = ${id} AND deadline > clock_timestamp()`);
    requireThat(live);
    if (process.env.MCP_PICKUP_TEST === "1") {
      const ticket = randomBytes(32);
      await tx.execute(sql`INSERT INTO pickup.tickets(request_id,ticket_hash) VALUES(${id},${sha(ticket)})`);
      return { id, code, ticket:[...ticket] };
    }
    return { id, code };
  });
}

export async function listen(identity, pickup) {
  if (pickup && process.env.MCP_PICKUP_TEST !== "1") throw Error("Pickup lab only");
  const routes = new Map([["/challenge",challenge],["/prove",prove]]);
  if (pickup) {
    routes.set("/pickup/challenge",pickup.challenge);
    routes.set("/pickup/collect",pickup.collect);
  }
  const server = createServer({ ...identity, minVersion: "TLSv1.3", maxVersion: "TLSv1.3",
    maxHeaderSize: 4096, requestTimeout: 5000, headersTimeout: 3000 }, async (req, res) => {
    const reply = (status, data = {}) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", connection: "close" });
      res.end(JSON.stringify(data));
    };
    try {
      if (req.method !== "POST" || !routes.has(req.url) ||
          req.socket.servername !== "mcp.example.com" || req.socket.isSessionReused() ||
          req.headers.host !== "mcp.example.com:" + server.address().port ||
          req.headers["content-type"] !== "application/json" || req.headers["content-encoding"] ||
          req.headers.authorization || req.headers.cookie || req.headers.origin) return reply(403);
      const chunks = [];
      let length = 0;
      for await (const part of req) {
        length += part.length;
        if (length > 18000) return reply(413);
        chunks.push(part);
      }
      const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const result = await routes.get(req.url)(input);
      if (pickup && result === "drop-reply") return res.destroy();
      if (typeof result === "object") return reply(200, result);
      reply(result === "unknown" ? 503 : 403);
    } catch { reply(403); }
  });
  server.maxConnections = 16;
  server.setTimeout(8000, socket => socket.destroy());
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  return server;
}
