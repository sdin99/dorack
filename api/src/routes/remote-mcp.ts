import { createHash, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Context } from "hono";
import { db } from "../db/index.js";
import { CLAUDE } from "../lib/client-label.js";
import { seen, tokenIn } from "../lib/ai-token.js";
import { env } from "../lib/env.js";
import distribution from "../distribution.json" with { type: "json" };
import { summaryStatus } from "../lib/summary-transport.js";
import { summaryDigest as digest } from "../lib/summary-access.js";
import { summaryState } from "../lib/summary-control.js";
import { hasRemoteAccess, remoteSummary } from "../lib/mcp-reads.js";
import { decodeMcp, legacy, supportedVersions } from "../lib/mcp-protocol.js";
import { SUMMARY_POLICY_VERSION, SUMMARY_SCOPE } from "../lib/status-summary.js";

import { callNodes, isNodeTool, nodeTools } from "../ai-nodes/mcp.js";
import { bookTools, callBook } from "../runbooks/mcp.js";
import { callMonitoring, isMonitoringTool, monitoringTools } from "../usage/mcp.js";

const booksPath = "/mcp/runbooks";
const booksScope = "runbooks";
const protectedPath = "/.well-known/oauth-protected-resource";
const metadata = "/.well-known/oauth-authorization-server";
export const remotePaths = new Set([booksPath, protectedPath + booksPath, protectedPath, protectedPath + "/mcp", metadata,
  "/oauth/register", "/oauth/authorize", "/oauth/token", "/mcp"]);
const issuer = "https://" + env.SUMMARY_HOST;
const booksResource = issuer + booksPath;
const resource = issuer + "/mcp";
const ui = process.env.DORACK_MCP_UI_ORIGIN;
const scope = SUMMARY_SCOPE;
export const opaque = () => randomBytes(32).toString("base64url");
export const hash = (value: string) => digest(JSON.stringify(["ai", resource, ui, value]));
function uiOrigin() {
  if (!ui) return "origin";
  try {
    const url = new URL(ui);
    if (ui === url.origin && url.protocol === "https:" && url.hostname !== new URL(issuer).hostname) return null;
  } catch { /* reported below */ }
  return "origin_invalid";
}
// What still blocks new connections. Fixed codes only, never a configured
// address, path or certificate detail.
export function endpointMissing() {
  const receiver = summaryStatus();
  return [
    receiver === "ready" ? null : receiver === "off" ? "receiver" : receiver === "config" ? "receiver_config" : "receiver_tls",
    env.COOKIE_SECURE ? null : "cookie",
    uiOrigin(),
  ].filter(code => code !== null);
}
export const endpoint = () => endpointMissing().length ? null : resource;

// Public clients only. The registration binds the exact callback, never an app
// identity. Do not resolve client-provided metadata or fetch arbitrary URLs.
function callback(uri: string) {
  if (uri === CLAUDE) return true;
  const match = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):([1-9]\d{3,4})\/[a-zA-Z0-9_\/-]*$/.exec(uri);
  return !!match && Number(match[1]) >= 1024 && Number(match[1]) <= 65535 && uri.length <= 256;
}
function registration(uri: string) {
  return hash("public:" + uri);
}
function unique(params: URLSearchParams) {
  return new Set(params.keys()).size === params.size;
}
class InvalidBody extends Error {}
const mediaType = (c: Context) => c.req.header("content-type")?.split(";", 1)[0].trim().toLowerCase();
export async function limitedBody(c: Context, max = 32768) {
  const reader = c.req.raw.body?.getReader();
  if (!reader) throw new InvalidBody();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) return Buffer.concat(chunks).toString("utf8");
    size += value.length;
    if (size > max) { await reader.cancel(); throw new InvalidBody(); }
    chunks.push(value);
  }
}

async function authorize(c: Context, q: URLSearchParams) {
  const books = q.get("resource") === booksResource;
  const uri = q.get("redirect_uri") ?? "";
  const challenge = q.get("code_challenge") ?? "";
  const state = q.get("state") ?? "";
  if (!unique(q) || !callback(uri) || q.get("client_id") !== registration(uri) ||
      q.get("response_type") !== "code" || q.get("code_challenge_method") !== "S256" ||
      !/^[A-Za-z0-9_-]{43}$/.test(challenge) || !state || state.length > 1024 ||
      (!books && q.get("resource") !== resource) || (q.has("scope") && q.get("scope") !== (books ? booksScope : scope))) {
    return c.json({ error: "invalid_request" }, 400);
  }
  const ticket = opaque();
  const [request] = await db.execute(sql`INSERT INTO auth.ai_requests
    (ticket,client_id,redirect_uri,challenge,state,generation,books)
    SELECT ${hash(ticket)}, ${registration(uri)}, ${uri}, ${challenge}, ${state}, g.generation, ${books}
    FROM auth.ai_gate g JOIN auth.summary_control s ON s.id=g.id AND s.stop_generation=g.generation
    WHERE g.id=1 RETURNING generation`);
  if (!request) return c.json({ error: "access_denied" }, 403);
  return c.redirect(ui + "/settings/mcp#request=" + ticket, 302);
}

async function exchange(c: Context, p: URLSearchParams) {
  const refresh = p.get("grant_type") === "refresh_token";
  const secret = p.get(refresh ? "refresh_token" : "code") ?? "";
  const verifier = p.get("code_verifier") ?? "";
  if (!unique(p) || !/^[A-Za-z0-9_-]{43}$/.test(secret) || !p.get("client_id") ||
      (p.has("scope") && ![scope,booksScope].includes(p.get("scope")!)) ||
      (![resource,booksResource].includes(p.get("resource")!) && (!refresh || p.has("resource"))) ||
      (!refresh && (p.get("grant_type") !== "authorization_code" || !/^[\w.~-]{43,128}$/.test(verifier)))) {
    return c.json({ error: "invalid_request" }, 400);
  }
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const token = "dorack_ai_" + opaque();
  const next = opaque();
  const result = await db.transaction(async tx => {
    const condition = refresh ? sql`l.refresh_hash=${hash("refresh:" + secret)}`
      : sql`l.code_hash=${hash("code:" + secret)} AND l.deadline>clock_timestamp()
        AND l.challenge=${challenge} AND l.redirect_uri=${p.get("redirect_uri") ?? ""}`;
    const [row] = await tx.execute(sql`SELECT g.id, l.generation, l.books FROM auth.ai_links l
      JOIN auth.mcp_connections g ON g.id=l.connection_id AND g.revision=l.revision
      WHERE ${condition} AND l.client_id=${p.get("client_id")}
      AND g.approved_generation=l.generation AND g.suspended_at IS NULL AND g.revoked_at IS NULL
      AND g.policy_version=${SUMMARY_POLICY_VERSION} AND g.expires_at>clock_timestamp()
      FOR UPDATE OF g,l`);
    if (!row && refresh) {
      // The caller presenting a used refresh token may be either party.
      // Invalidate the entire family, including the newest access token.
      await tx.execute(sql`UPDATE auth.mcp_connections g SET revoked_at=clock_timestamp()
        FROM auth.ai_rotations r JOIN auth.ai_links l ON l.connection_id=r.connection_id
        WHERE g.id=r.connection_id AND r.spent_hash=${hash("refresh:" + secret)}
        AND l.client_id=${p.get("client_id")} AND g.revoked_at IS NULL`);
    }
    if (!row || (p.has("resource") && p.get("resource") !== (row.books ? booksResource : resource)) ||
        (p.has("scope") && p.get("scope") !== (row.books ? booksScope : scope)) ||
        (await summaryState(tx, "share")).stopGeneration !== row.generation) return null;
    if (refresh) {
      await tx.execute(sql`INSERT INTO auth.ai_rotations(spent_hash,connection_id,expires_at)
        SELECT ${hash("refresh:" + secret)},id,expires_at FROM auth.mcp_connections WHERE id=${row.id}`);
    }
    const [issued] = await tx.execute(sql`UPDATE auth.ai_links l SET code_hash=NULL,
      refresh_hash=${hash("refresh:" + next)},access_hash=${hash(token)},
      access_until=least(clock_timestamp()+interval '5 minutes',g.expires_at)
      FROM auth.mcp_connections g WHERE l.connection_id=${row.id} AND g.id=l.connection_id
      AND ${condition} AND g.expires_at>clock_timestamp()
      RETURNING ceil(extract(epoch FROM l.access_until-clock_timestamp()))::integer AS ttl`);
    return issued && {ttl:issued.ttl,scope:row.books ? booksScope : scope};
  });
  if (!result) return c.json({ error: "invalid_grant" }, 400);
  return c.json({ access_token: token, token_type: "Bearer", expires_in: result.ttl, refresh_token: next, scope: result.scope });
}

const tool = { name: "get_status_summary", description: "Read only the six status counts for the approved nodes.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } };

/** `here` is the address of the management page, which takes tokens only and says nothing of a sign-in.
 * Some apps would leave out their token if it did. */
async function rpc(c: Context, from: string | null, here = false) {
  const authorization = c.req.header("authorization"), fixed = tokenIn(authorization);
  const token = here ? undefined : /^Bearer (dorack_ai_[\w-]{43})$/i.exec(authorization ?? "")?.[1];
  const key = fixed ?? (token && hash(token));
  const books = !!fixed || c.req.path === booksPath;
  const isOpen = () => here || !!endpoint();
  const deny = () => {
    c.header("WWW-Authenticate", here ? authorization ? 'Bearer error="invalid_token"' : "Bearer"
      : 'Bearer resource_metadata="' + issuer + protectedPath + c.req.path + '", scope="' + (c.req.path === booksPath ? booksScope : scope) + '"');
    return c.json({ error: "unauthorized" }, 401);
  };
  if (!key || !await hasRemoteAccess(key)) return deny();
  const [bound] = await db.execute(sql`SELECT 1 FROM auth.ai_links WHERE access_hash=${key} AND books=${books}`);
  if (!bound) return deny();
  if (fixed) await seen(key, from);
  if (c.req.method !== "POST") {
    c.header("Allow", "POST");
    return c.body(null, 405);
  }
  if (mediaType(c) !== "application/json") return c.body(null, 415);
  const msg = decodeMcp(await limitedBody(c), c.env.incoming.headersDistinct);
  if (msg.kind === "reject") return c.json(msg.body, 400);
  if (msg.kind === "notification") return c.body(null, 202);
  const { id, method, params, modern } = msg;
  const serverInfo = {
    name: "dorack", version: "1.0.0",
    ...(distribution.publicSource ? { websiteUrl: distribution.publicSource } : {}),
  };
  const capabilities = { tools: {} };
  const result = (value: object) => c.json({ jsonrpc: "2.0", id, result: modern
    ? { resultType: "complete", _meta: { "io.modelcontextprotocol/serverInfo": serverInfo }, ...value }
    : value });
  const error = (code: number, message: string, status: 400 | 404) =>
    c.json({ jsonrpc: "2.0", id, error: { code, message } }, modern ? status : 200);
  const unknown = () => error(-32601, "Method not found", 404);
  // Discovery and tool listings are specific to a live grant. Never cache
  // a prior authorization decision or the returned counts.
  const cache = { ttlMs: 0, cacheScope: "private" };
  switch (method) {
    case "server/discover":
      return modern ? result({ supportedVersions, capabilities, ...cache }) : unknown();
    case "initialize": {
      if (modern) return unknown();
      const v = params.protocolVersion;
      const protocolVersion = typeof v === "string" && legacy.includes(v) ? v : legacy[0];
      return result({ protocolVersion, capabilities, serverInfo: params.protocolVersion === legacy[0]
        ? serverInfo : { name: serverInfo.name, version: serverInfo.version } });
    }
    case "ping": return result({});
    case "tools/list": return result({ tools: [tool,...(books ? [...await bookTools(key), ...await monitoringTools(key), ...await nodeTools(key)] : [])], ...(modern ? cache : {}) });
    case "tools/call": {
      const args = params.arguments;
      if (books && (isMonitoringTool(params.name) || isNodeTool(params.name))) {
        const read = isNodeTool(params.name) ? await callNodes(key, params.name, args, isOpen) : await callMonitoring(key, params.name, args, isOpen);
        return result("data" in read ? { content: [{ type: "text", text: JSON.stringify(read.data) }], structuredContent: read.data }
          : { isError: true, content: [{ type: "text", text: read.error }] });
      }
      if (books && params.name !== tool.name) {
        const data = await callBook(key,params.name,args,isOpen);
        if (data === "limited") return c.body(null,429);
        if (data === "invalid") return error(-32602,"Check the tool name and arguments against the latest tool list.",400);
        if (!data) {
          // Keep denied, missing, filtered and stale documents indistinguishable.
          // Expose a tool error to the model even when the transport uses HTTP 200.
          const text = "Dorack could not complete the runbook request. Check runbook permissions and refresh the tool list. " +
            "Review the latest document and AI change history before trying again. Never retry a write automatically.";
          return result({isError:true,content:[{type:"text",text}]});
        }
        return result({content:[{type:"text",text:JSON.stringify(data)}],structuredContent:data});
      }
      if (params.name !== tool.name || (args !== undefined && (!args || typeof args !== "object" ||
          Array.isArray(args) || Object.keys(args).length))) return error(-32602, "Invalid params", 400);
      const read = await remoteSummary(key, isOpen);
      if (read.status === 403) return deny();
      if (!("summary" in read)) return c.body(null, read.status === 429 ? 429 : 503);
      return result({ content: [{ type: "text", text: JSON.stringify(read.summary) }], structuredContent: read.summary });
    }
    default: return unknown();
  }
}

const foreign = (c: Context) => !!(c.req.header("origin") || c.req.header("cookie") || c.req.header("x-api-key"));
/** The same tools on the address of the management page. Only for connections by token. */
export async function tokenMcp(c: Context, from: string | null) {
  if (c.req.url.includes("?")) return c.body(null, 404);
  if (foreign(c)) return c.body(null, 403);
  try { return await rpc(c, from, true); }
  catch (err) { return err instanceof InvalidBody ? c.json({ error: "invalid_request" }, 400) : c.json({ error: "unavailable" }, 503); }
}

// Only dispatched by the already authenticated HTTPS ingress, never the SPA.
export async function remoteMcp(c: Context, from: string | null) {
  const path = c.req.path;
  const method = c.req.method;
  if (!endpoint() || (path !== "/oauth/authorize" && c.req.url.includes("?"))) return c.body(null, 404);
  if (foreign(c)) return c.body(null, 403);
  try {
    if (path === "/mcp" || path === booksPath) return await rpc(c, from);
    if (method === "GET") {
      if (path === metadata) return c.json({ issuer, authorization_endpoint: issuer + "/oauth/authorize",
        registration_endpoint: issuer + "/oauth/register", token_endpoint: issuer + "/oauth/token",
        grant_types_supported: ["authorization_code","refresh_token"], response_types_supported: ["code"],
        scopes_supported: [scope,booksScope], token_endpoint_auth_methods_supported: ["none"], code_challenge_methods_supported: ["S256"] });
      if (path === protectedPath + booksPath) return c.json({resource:booksResource,
        authorization_servers:[issuer],scopes_supported:[booksScope]});
      if (path.startsWith(protectedPath)) return c.json({ resource, authorization_servers: [issuer], scopes_supported: [scope] });
      if (path === "/oauth/authorize") return await authorize(c, new URL(c.req.url).searchParams);
    }
    if (method === "POST") {
      const type = mediaType(c);
      if (path === "/oauth/register" && type === "application/json") {
        const raw = await limitedBody(c);
        let body;
        try { body = JSON.parse(raw); } catch { throw new InvalidBody(); }
        const uri = body?.redirect_uris?.[0];
        if (!Array.isArray(body?.redirect_uris) || body.redirect_uris.length !== 1 ||
            typeof uri !== "string" || !callback(uri) || (body.token_endpoint_auth_method ?? "none") !== "none") {
          return c.json({ error: "invalid_client_metadata" }, 400);
        }
        return c.json({ client_id: registration(uri), redirect_uris: [uri], token_endpoint_auth_method: "none",
          grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }, 201);
      }
      if (path === "/oauth/token" && type === "application/x-www-form-urlencoded") {
        return await exchange(c, new URLSearchParams(await limitedBody(c)));
      }
    }
    const allow = path === "/oauth/register" || path === "/oauth/token" ? "POST" : "GET";
    if (method === allow) return c.json({ error: "invalid_request" }, 415);
    c.header("Allow", allow);
    return c.body(null, 405);
  } catch (err) {
    if (err instanceof InvalidBody) return c.json({ error: "invalid_request" }, 400);
    return c.json({ error: "unavailable" }, 503);
  }
}
