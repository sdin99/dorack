// AI connections by address and token, for the apps that ask for nothing else. Each one is
// a connection like those with a sign-in: the same rights, limits, stops and records.
import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { env } from "./env.js";
import { summaryDigest } from "./summary-access.js";
import { summaryState } from "./summary-control.js";
import type { Tx } from "./software-links.js";
import { SUMMARY_POLICY_VERSION, SUMMARY_SCOPE } from "./status-summary.js";

export const TOKEN_APPS = ["cursor", "vscode", "code", "codex", "gemini", "n8n", "other"];
export const TOKEN_DAYS = [7, 30, 90];
const PREFIX = "dorack_token_", NAME = 60;
const bearer = new RegExp("^Bearer (" + PREFIX + "[A-Za-z0-9_-]{43})$", "i");

/** Not of the MCP domain or any other setting, or changing one would end every token. */
const hashOf = (token: string) => summaryDigest("ai-token:" + token);
export function tokenIn(authorization: string | undefined) {
  const token = bearer.exec(authorization ?? "")?.[1];
  return token ? hashOf(token) : null;
}

/** It goes along with every request, so only over HTTPS, or within this computer. */
export const tokenAddress = (host: string | undefined) => !!host && (env.COOKIE_SECURE || /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host));

/** Without any token the address is as closed as if there were none. */
export async function anyToken() {
  const [row] = await db.execute(sql`SELECT 1 FROM auth.ai_links l JOIN auth.mcp_connections g ON g.id=l.connection_id
    WHERE l.name IS NOT NULL AND l.access_until>clock_timestamp() AND g.revoked_at IS NULL AND g.suspended_at IS NULL LIMIT 1`);
  return !!row;
}

/** When an app last came, and from where, if that is known. */
export async function seen(hash: string, from: string | null) {
  await db.execute(sql`UPDATE auth.ai_links SET seen_at=clock_timestamp(), seen_from=${from} WHERE access_hash=${hash}
    AND (seen_at IS NULL OR seen_at < clock_timestamp() - interval '10 seconds' OR seen_from IS DISTINCT FROM ${from})`);
}

export function nameOf(value: unknown) {
  const name = typeof value === "string" ? value.trim() : "";
  return name && name.length <= NAME && !/\p{Cc}/u.test(name) ? name : null;
}

/** False after an emergency stop, until somebody allows new connections again. */
async function unlocked(tx: Tx) {
  const { stopGeneration } = await summaryState(tx, "share");
  const [gate] = await tx.execute<{ generation: number }>(sql`SELECT generation FROM auth.ai_gate WHERE id=1`);
  return gate?.generation === stopGeneration ? { generation: stopGeneration } : null;
}

type New = { id: string; owner: string; name: string; app: string; days: number; uids: string[]; watch: object | null };
export async function addToken(tx: Tx, { id, owner, name, app, days, uids, watch }: New) {
  const open = await unlocked(tx);
  if (!open) return null;
  const token = PREFIX + randomBytes(32).toString("base64url");
  const [grant] = await tx.execute<{ expires: string }>(sql`INSERT INTO auth.mcp_connections (id,issuer_id,peer_hash,scope,policy_version,node_uids,issued_at,expires_at,approved_generation)
    VALUES (${id},${owner},${summaryDigest("ai-token-link:" + id)},${SUMMARY_SCOPE},${SUMMARY_POLICY_VERSION},${sql.param(uids)}::uuid[],statement_timestamp(),statement_timestamp()+make_interval(hours => ${days * 24}),${open.generation})
    RETURNING expires_at AS expires`);
  await tx.execute(sql`INSERT INTO auth.ai_links (connection_id,client_id,redirect_uri,challenge,deadline,revision,generation,books,access_hash,access_until,name,app,watch_policy)
    VALUES (${id},'token','token','token',clock_timestamp(),1,${open.generation},true,${hashOf(token)},${grant.expires},${name},${app},${watch && JSON.stringify(watch)}::jsonb)`);
  return token;
}

const mine = (id: string, owner: string) => sql`g.id=${id} AND g.issuer_id=${owner} AND g.revoked_at IS NULL AND g.suspended_at IS NULL
  AND EXISTS (SELECT 1 FROM auth.ai_links l WHERE l.connection_id=g.id AND l.name IS NOT NULL)`;
/** Another token for the same connection, also for one that is over. The one before stops at once. */
export async function renewToken(tx: Tx, id: string, owner: string, days: number) {
  const open = await unlocked(tx);
  const [grant] = open ? await tx.execute<{ expires: string; revision: number }>(sql`UPDATE auth.mcp_connections g SET issued_at=statement_timestamp(),
    expires_at=statement_timestamp()+make_interval(hours => ${days * 24}), approved_generation=${open.generation} WHERE ${mine(id, owner)} RETURNING expires_at AS expires, revision`) : [];
  if (!open || !grant) return null;
  const token = PREFIX + randomBytes(32).toString("base64url");
  await tx.execute(sql`UPDATE auth.ai_links SET access_hash=${hashOf(token)}, access_until=${grant.expires}, revision=${grant.revision}, generation=${open.generation},
    seen_at=NULL, seen_from=NULL WHERE connection_id=${id}`);
  return token;
}
/** After a stop the same token works again, until the day it always had. */
export async function resumeToken(tx: Tx, id: string, owner: string) {
  const open = await unlocked(tx);
  const [grant] = open ? await tx.execute<{ revision: number }>(sql`UPDATE auth.mcp_connections g SET approved_generation=${open.generation}
    WHERE ${mine(id, owner)} AND g.expires_at>clock_timestamp() AND g.approved_generation IS DISTINCT FROM ${open.generation} RETURNING revision`) : [];
  if (!open || !grant) return false;
  await tx.execute(sql`UPDATE auth.ai_links SET revision=${grant.revision}, generation=${open.generation} WHERE connection_id=${id}`);
  return true;
}
