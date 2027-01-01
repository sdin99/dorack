import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { and, arrayOverlaps, gt, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { nodes, mcpConnections as grants, summaryKeys } from "../db/schema.js";
import { env } from "../lib/env.js";
import { SESSION_COOKIE } from "../lib/cookie.js";
import { lockSessionOwner } from "../lib/session.js";
import { appOf, approvedNotes, bookNote, undoneNote } from "../ai-nodes/notes.js";
import { note, type Note } from "../lib/activity.js";
import { addToken, nameOf, renewToken, resumeToken, TOKEN_APPS, TOKEN_DAYS, tokenAddress } from "../lib/ai-token.js";
import { clientLabel, linkFrom } from "../lib/client-label.js";
import { reauth } from "../lib/reauth.js";
import { summaryAccess } from "../lib/summary-access.js";
import { summaryState } from "../lib/summary-control.js";
import { stopMcpConnection } from "../lib/mcp-control.js";
import { collectorPolicy } from "../lib/node-write.js";
import { readStatusSummary, SUMMARY_POLICY_VERSION, SUMMARY_SCOPE, uidPattern } from "../lib/status-summary.js";
import { endpoint, endpointMissing, hash, limitedBody, opaque } from "./remote-mcp.js";

import { reportsSoon } from "../usage/reports.js";
import { firstWatch, manageMonitoring } from "./monitoring-access.js";
import { changesFor, decideChanges, manageNodes } from "./node-access.js";
import { manageBooks } from "./runbook-access.js";

export const aiConnections = new Hono();
const ticketPattern = /^[\w-]{43}$/;
const maxAge = 30 * 86400000;
const origin = process.env.DORACK_MCP_UI_ORIGIN;

const nodeUids = (uids: unknown): uids is string[] => Array.isArray(uids) && !!uids.length && uids.length <= 10000 &&
  uids.every(uid => typeof uid === "string" && uidPattern.test(uid)) && new Set(uids).size === uids.length;

/** The most that a policy allows: to save directly, to propose, or to read. */
const strongest = (policy: string, ...keys: string[]) => { const values = sql.raw(`(${keys.map(key => `${policy}->>'${key}'`).join(", ")})`);
  return sql`CASE WHEN 'direct' IN ${values} THEN 'direct' WHEN 'propose' IN ${values} THEN 'propose' WHEN ${sql.raw(policy)} IS NOT NULL THEN 'read' END`; };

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
  const me = c.get("user").id;
  const rows = await db.execute(sql`SELECT g.id, g.issuer_id=${me} AS mine, u.username AS maker, g.node_uids AS uids, g.expires_at AS expires, g.last_used_at AS last,
    g.revoked_at IS NOT NULL AS revoked, g.suspended_at IS NOT NULL AS suspended,
    g.approved_generation IS DISTINCT FROM ${state.stopGeneration} AS paused,
    l.books, l.book_policy IS NOT NULL AS "booksOn", l.watch_policy IS NOT NULL AS "monitoringOn", l.node_policy IS NOT NULL AS "nodesOn",
    (l.watch_policy->>'usage')::boolean AS usage, (l.watch_policy->>'events')::boolean AS events, ${strongest("l.book_policy", "read", "create", "edit")} AS "bookMode",
    ${strongest("l.node_policy", "create", "edit", "delete", "install")} AS "nodeMode",
    (SELECT count(*)::integer FROM inventory.ai_changes a WHERE a.connection_id=g.id AND a.state='pending') AS "nodeProposals",
    (SELECT count(*)::integer FROM docs.ai_changes a WHERE a.connection_id=g.id AND a.state='pending') AS proposals,
    ${linkFrom} AS uri, l.name, l.app AS client, l.seen_at AS seen, l.seen_from AS "seenFrom", l.code_hash IS NOT NULL AS pending, l.deadline
    FROM auth.mcp_connections g JOIN auth.ai_links l ON g.id=l.connection_id LEFT JOIN auth.users u ON u.id=g.issuer_id
    ORDER BY g.issued_at DESC`);
  return c.json({ endpoint: endpoint(), missing: endpointMissing(), tokens: tokenAddress(c.req.header("host")), locked: gate?.generation !== state.stopGeneration,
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
  const tell = (notes: Note[]) => notes.forEach(one => note(c,one.action,one.target,one.detail,one.via));
  if (action === "pause" || action === "revoke") {
    if (typeof body.id !== "string" || !uidPattern.test(body.id)) return invalid();
    const via = await appOf(body.id);
    if (!via || !await stopMcpConnection(cookie,body.id,action)) return conflict();
    note(c, action === "pause" ? "settings.ai-pause" : "settings.ai-revoke", via);
    return c.json({ok:true});
  }
  const books = ["books","books-off","books-review","books-preview","books-apply"].includes(action);
  const monitoring = ["monitoring","monitoring-off","monitoring-apply"].includes(action);
  const inventory = ["nodes","nodes-off","nodes-apply","nodes-undo"].includes(action);
  if (action === "decide") {
    const result = await decideChanges(body,user,cookie);
    if (typeof result === "object") tell(await approvedNotes(((body.apply ?? []) as {id:string}[]).map(one => one.id)));
    return typeof result === "object" ? c.json(result) : result === "invalid" ? invalid() : conflict();
  }
  const byToken = tokenAddress(c.req.header("host"));
  if (action === "token" || action === "token-renew" || action === "token-resume") {
    const { id = randomUUID(), days, uids } = body, name = nameOf(body.name), fresh = action === "token";
    if (typeof id !== "string" || !uidPattern.test(id) || (action !== "token-resume" && !TOKEN_DAYS.includes(days)) ||
        (fresh && (body.id !== undefined || !name || !TOKEN_APPS.includes(body.app) || !nodeUids(uids) ||
          typeof body.usage !== "boolean" || typeof body.events !== "boolean"))) return invalid();
    if (!byToken) return conflict();
    const asked = await reauth(user,body.password);
    if (asked !== "ok") return asked === "limited" ? c.json({error:"limit"},429) : c.json({error:"reauth"},403);
    const made = await db.transaction(async tx => {
      if (await lockSessionOwner(tx,cookie) !== user) return null;
      if (action === "token-renew") return { token: await renewToken(tx,id,user,days) };
      if (action === "token-resume") return await resumeToken(tx,id,user) && {};
      uids.sort();
      const grant={id,issuerId:user,nodeUids:uids,expiresAtMs:Date.now()+days*86400000,scope:SUMMARY_SCOPE,policyVersion:SUMMARY_POLICY_VERSION,state:"active" as const};
      if (!(await readStatusSummary(tx,()=>summaryAccess(tx,grant),collectorPolicy)).ok) return null;
      const watch = await firstWatch(tx,uids,body);
      return { token: await addToken(tx,{id,owner:user,name:name!,app:body.app,days,uids,watch}), watched: watch?.uids.length ?? 0 };
    });
    if (!made || ("token" in made && !made.token)) return conflict();
    if (fresh) reportsSoon();
    note(c, fresh ? "settings.ai-token" : action === "token-renew" ? "settings.ai-renew" : "settings.ai-resume", fresh ? name : await appOf(id));
    return c.json({ id, ...made });
  }
  if (!books && !monitoring && !inventory && !["unlock","preview","approve","deny","request"].includes(action)) return invalid();
  // A connection by token is managed where it is used, and both kinds wait for the same lock.
  const [own] = typeof body.id === "string" && uidPattern.test(body.id) ? await db.execute(sql`SELECT 1 FROM auth.ai_links WHERE connection_id=${body.id} AND name IS NOT NULL`) : [];
  const live = (own || action === "unlock") && byToken || endpoint() && c.req.header("origin") === origin && !own;
  if (!books && !monitoring && !inventory && !live && !(action === "preview" && !body.ticket)) return conflict();
  if (action === "approve" || action === "unlock" || action === "books-apply" || action === "monitoring-apply" || action === "nodes-apply") {
    const asked = await reauth(user,body.password);
    if (asked !== "ok") return asked === "limited" ? c.json({error:"limit"},429) : c.json({error:"reauth"},403);
  }
  const rights = async (field: string) => {
    const via = typeof body.id === "string" && await appOf(body.id);
    if (!via) return;
    if (action.endsWith("-apply") || action.endsWith("-off")) note(c,"settings.ai-rights",via,{fields:[field]});
    else if (action === "books-review") tell(await bookNote(body.change,body.decision,via));
    else if (action === "nodes-undo") tell([await undoneNote(body.change,via)]);
  };
  if (books) {
    const result = await manageBooks(action,body,user,cookie,!!live).catch(()=>null);
    if (result) await rights("books");
    return result ? c.json(result) : conflict();
  }
  if (monitoring) {
    const result = await manageMonitoring(action,body,user,cookie,!!live).catch(()=>null);
    if (result) await rights("monitoring");
    return result ? c.json(result) : conflict();
  }
  if (inventory) {
    const result = await manageNodes(action,body,user,cookie,!!live).catch(()=>null);
    if (result) await rights("nodes");
    return result ? c.json(result) : conflict();
  }
  return db.transaction(async tx => {
    if (await lockSessionOwner(tx,cookie) !== user) return conflict();
    if (action === "unlock") {
      const state=await summaryState(tx,"share");
      if (body.generation !== state.stopGeneration) return conflict();
      await tx.execute(sql`UPDATE auth.ai_gate SET generation=${state.stopGeneration} WHERE id=1`);
      note(c,"settings.ai-unlock");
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
        !nodeUids(uids)) return invalid();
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
    note(c,"settings.ai-connect",clientLabel(req.redirect_uri));
    const url=new URL(req.redirect_uri);
    url.searchParams.set("code",code);
    url.searchParams.set("state",req.state);
    return c.json({url:url.href});
  });
});
