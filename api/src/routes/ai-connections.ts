import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { and, arrayOverlaps, eq, gt, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { nodes, users, mcpConnections as grants, summaryKeys } from "../db/schema.js";
import { env } from "../lib/env.js";
import { SESSION_COOKIE } from "../lib/cookie.js";
import { lockSessionOwner } from "../lib/session.js";
import { rateLimit, rateLimitReset } from "../lib/ratelimit.js";
import { verifyPassword } from "../lib/password.js";
import { summaryAccess } from "../lib/summary-access.js";
import { summaryState } from "../lib/summary-control.js";
import { stopMcpConnection } from "../lib/mcp-control.js";
import { collectorPolicy } from "../lib/node-write.js";
import { readStatusSummary, SUMMARY_POLICY_VERSION, SUMMARY_SCOPE, uidPattern } from "../lib/status-summary.js";
import { clientLabel, endpoint, endpointMissing, hash, limitedBody, opaque } from "./remote-mcp.js";

import { manageMonitoring } from "./monitoring-access.js";
import { changesFor, decideChanges, manageNodes } from "./node-access.js";
import { manageBooks } from "./runbook-access.js";

export const aiConnections = new Hono();
const ticketPattern = /^[\w-]{43}$/;
const maxAge = 30 * 86400000;
const origin = process.env.DORACK_MCP_UI_ORIGIN;

aiConnections.onError((_e,c) => c.json({ error: "unavailable" }, 503));
aiConnections.use("*", async (c,next) => {
  c.header("Cache-Control","no-store");
  const host = c.req.header("host");
  const from = c.req.header("origin");
  const site = c.req.header("sec-fetch-site");
  if (c.get("auth").kind !== "session" || c.req.header("authorization") !== undefined ||
      c.req.header("x-dorack-ui") !== "ai" || c.req.url.includes("?") || !host ||
      (site && site !== "same-origin") ||
      ((from || c.req.method !== "GET") && from !== "https://" + host && (env.COOKIE_SECURE || from !== "http://" + host)) ||
      (c.req.method === "POST" && c.req.header("content-type") !== "application/json")) {
    return c.json({ error: "session_required" },403);
  }
  await next();
});

aiConnections.get("/", async c => {
  const state = await summaryState();
  const [gate] = await db.execute(sql`SELECT generation FROM auth.ai_gate WHERE id=1`);
  const rows = await db.execute(sql`SELECT g.id, g.node_uids AS uids, g.expires_at AS expires, g.last_used_at AS last,
    g.revoked_at IS NOT NULL AS revoked, g.suspended_at IS NOT NULL AS suspended,
    g.approved_generation IS DISTINCT FROM ${state.stopGeneration} AS paused,
    l.books, l.book_policy IS NOT NULL AS "booksOn", l.watch_policy IS NOT NULL AS "monitoringOn", l.node_policy IS NOT NULL AS "nodesOn",
    (SELECT count(*)::integer FROM inventory.ai_changes a WHERE a.connection_id=g.id AND a.state='pending') AS "nodeProposals",
    (SELECT count(*)::integer FROM docs.ai_changes a WHERE a.connection_id=g.id AND a.state='pending') AS proposals,
    l.redirect_uri AS uri, l.code_hash IS NOT NULL AS pending, l.deadline
    FROM auth.mcp_connections g JOIN auth.ai_links l ON g.id=l.connection_id
    WHERE g.issuer_id=${c.get("user").id} ORDER BY g.issued_at DESC`);
  return c.json({ endpoint: endpoint(), missing: endpointMissing(), locked: gate?.generation !== state.stopGeneration,
    generation: state.stopGeneration, rows: rows.map(({uri,...row}) => ({...row, app: clientLabel(String(uri))})) });
});

aiConnections.get("/changes", async c => c.json(await changesFor(c.get("user").id, clientLabel)));

aiConnections.post("/:action", async c => {
  const action = c.req.param("action");
  const body = await limitedBody(c, 512000).then(JSON.parse).catch(()=>null);
  const invalid = () => c.json({error:"invalid_request"},400);
  const conflict = () => c.json({error:"review_required"},409);
  if (!body || typeof body !== "object" || Array.isArray(body)) return invalid();
  const user = c.get("user").id;
  const cookie = getCookie(c,SESSION_COOKIE)!;
  if (action === "pause" || action === "revoke") {
    if (typeof body.id !== "string" || !uidPattern.test(body.id)) return invalid();
    const [link] = await db.execute(sql`SELECT 1 FROM auth.ai_links WHERE connection_id=${body.id}`);
    return link && await stopMcpConnection(cookie,body.id,action) ? c.json({ok:true}) : conflict();
  }
  const books = ["books","books-off","books-review","books-preview","books-apply"].includes(action);
  const monitoring = ["monitoring","monitoring-off","monitoring-apply"].includes(action);
  const inventory = ["nodes","nodes-off","nodes-apply","nodes-undo"].includes(action);
  if (action === "decide") {
    const result = await decideChanges(body,user,cookie);
    return typeof result === "object" ? c.json(result) : result === "invalid" ? invalid() : conflict();
  }
  if (!books && !monitoring && !inventory && !["unlock","preview","approve","deny","request"].includes(action)) return invalid();
  const live = endpoint() && c.req.header("origin") === origin;
  if (!books && !monitoring && !inventory && !live && !(action === "preview" && !body.ticket)) return conflict();
  if (action === "approve" || action === "unlock" || action === "books-apply" || action === "monitoring-apply" || action === "nodes-apply") {
    const key = "ai-reauth:" + user;
    if (!rateLimit(key,{windowMs:900000,max:10})) return c.json({error:"limit"},429);
    const [owner] = await db.select({password:users.passwordHash}).from(users).where(eq(users.id,user));
    if (!owner || typeof body.password !== "string" || body.password.length>1024 ||
        !verifyPassword(body.password,owner.password)) return c.json({error:"reauth"},403);
    rateLimitReset(key);
  }
  if (books) {
    const result = await manageBooks(action,body,user,cookie,!!live).catch(()=>null);
    return result ? c.json(result) : conflict();
  }
  if (monitoring) {
    const result = await manageMonitoring(action,body,user,cookie,!!live).catch(()=>null);
    return result ? c.json(result) : conflict();
  }
  if (inventory) {
    const result = await manageNodes(action,body,user,cookie,!!live).catch(()=>null);
    return result ? c.json(result) : conflict();
  }
  return db.transaction(async tx => {
    if (await lockSessionOwner(tx,cookie) !== user) return conflict();
    if (action === "unlock") {
      const state=await summaryState(tx,"share");
      if (body.generation !== state.stopGeneration) return conflict();
      await tx.execute(sql`UPDATE auth.ai_gate SET generation=${state.stopGeneration} WHERE id=1`);
      return c.json({ok:true});
    }
    const ticket = body.ticket;
    if (ticket || action !== "preview") {
      if (typeof ticket!=="string" || !ticketPattern.test(ticket)) return invalid();
    }
    const [req] = ticket ? await tx.execute<{client_id:string; redirect_uri:string; state:string; books:boolean; generation:number; deadline:Date}>(sql`
      SELECT r.* FROM auth.ai_requests r JOIN auth.summary_control s ON s.id=1 AND r.generation=s.stop_generation
      WHERE ticket=${hash(ticket)} AND deadline>clock_timestamp() FOR UPDATE OF r`) : [];
    if (ticket && !req) return conflict();
    if (action === "request") return c.json({app:clientLabel(req.redirect_uri),books:req.books,callback:req.redirect_uri,deadline:req.deadline});
    if (action === "deny") {
      await tx.execute(sql`DELETE FROM auth.ai_requests WHERE ticket=${hash(ticket)}`);
      const url=new URL(req.redirect_uri);
      url.searchParams.set("error","access_denied");
      url.searchParams.set("state",req.state);
      return c.json({url:url.href});
    }
    const uids:string[]=body.uids;
    const now=Date.now();
    const expires=body.expires;
    if (!Number.isSafeInteger(expires) || expires<=now || expires>now+maxAge ||
        !Array.isArray(uids) || !uids.length || uids.length>10000 ||
        uids.some(uid=>typeof uid!=="string" || !uidPattern.test(uid)) || new Set(uids).size!==uids.length) return invalid();
    uids.sort();
    const id=randomUUID();
    const grant={id,issuerId:user,nodeUids:uids,expiresAtMs:expires,scope:SUMMARY_SCOPE,
      policyVersion:SUMMARY_POLICY_VERSION,state:"active" as const};
    const result=await readStatusSummary(tx,()=>summaryAccess(tx,grant),collectorPolicy);
    if(!result.ok) return conflict();
    const labels=await tx.select({uid:nodes.uid,id:nodes.id,name:nodes.name,type:nodes.type,parent:nodes.parentId})
      .from(nodes).where(inArray(nodes.uid,uids)).orderBy(nodes.uid);
    const links=await tx.select({id:grants.id}).from(grants).where(and(isNull(grants.revokedAt),
      isNull(grants.suspendedAt),gt(grants.expiresAt,new Date()),arrayOverlaps(grants.nodeUids,uids))).orderBy(grants.id);
    const keys=await tx.select({id:summaryKeys.id}).from(summaryKeys).where(and(isNotNull(summaryKeys.issuedAt),
      isNull(summaryKeys.revokedAt),isNull(summaryKeys.suspendedAt),gt(summaryKeys.expiresAt,new Date()),
      arrayOverlaps(summaryKeys.nodeUids,uids))).orderBy(summaryKeys.id);
    const state=await summaryState(tx,"share");
    if(req && state.stopGeneration!==req.generation) return conflict();
    const proof=hash(JSON.stringify(["review",cookie,user,ticket,req?.books,uids,expires,labels,result.summary,links,keys,
      state.stopGeneration,SUMMARY_POLICY_VERSION]));
    const overlap=!!(links.length||keys.length);
    if(action==="preview") return c.json({proof,summary:result.summary,overlap,labels});
    if(!req || (req.books && body.books !== true) || body.proof!==proof || body.confirm!==true ||
        (uids.length===1 && body.single!==true) || (overlap && body.overlap!==true)) return conflict();
    const code=opaque();
    const [consumed]=await tx.execute(sql`DELETE FROM auth.ai_requests WHERE ticket=${hash(ticket)}
      AND deadline>clock_timestamp() RETURNING challenge`);
    if(!consumed) return conflict();
    await tx.insert(grants).values({id,issuerId:user,peerHash:hash("link:"+id),scope:SUMMARY_SCOPE,
      policyVersion:SUMMARY_POLICY_VERSION,nodeUids:uids,expiresAt:new Date(expires),approvedGeneration:req.generation});
    await tx.execute(sql`INSERT INTO auth.ai_links
      (connection_id,client_id,redirect_uri,challenge,code_hash,deadline,revision,generation,books)
      VALUES (${id},${req.client_id},${req.redirect_uri},${consumed.challenge},${hash("code:"+code)},
        clock_timestamp()+interval '60 seconds',1,${req.generation},${req.books})`);
    const url=new URL(req.redirect_uri);
    url.searchParams.set("code",code);
    url.searchParams.set("state",req.state);
    return c.json({url:url.href});
  });
});
