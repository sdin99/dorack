import { sql } from "drizzle-orm";
import { lockSessionOwner } from "../lib/session.js";
import { uidPattern } from "../lib/status-summary.js";
import { reviewChange, withBooks } from "../runbooks/change.js";
import { activeLink, catalog, inventory, type Link, parsePolicy, scopeNodes, verify } from "../runbooks/policy.js";
import { hash } from "./remote-mcp.js";

export async function manageBooks(action: string, body: Record<string,unknown>, owner: string, cookie: string, live: boolean) {
  return withBooks(async (tx,stage) => {
    if (await lockSessionOwner(tx,cookie) !== owner) return null;
    const inv = await inventory(tx);
    const demo = body.id === undefined;
    const id = demo ? "" : body.id;
    if (typeof id !== "string" || (!demo && !uidPattern.test(id))) return null;
    const [link] = demo ? [{
      id, uids:inv.active.map(n=>n.uid), revision:"preview", policy:null, generation:0
    } as Link & { monitoring?: boolean }] : await tx.execute<Link & { monitoring?: boolean }>(sql`SELECT g.id, g.node_uids AS uids, l.generation,
      l.book_revision AS revision, l.book_policy AS policy, l.watch_policy IS NOT NULL AS monitoring
      FROM auth.mcp_connections g JOIN auth.ai_links l ON l.connection_id=g.id
      WHERE g.id=${id} AND g.issuer_id=${owner} AND l.books FOR UPDATE OF g,l`);
    if (!link) return null;
    const who = {owner,id};
    const allowed = new Set(link.uids);
    if (action === "books") {
      const history = demo ? [] : await tx.execute(sql`SELECT id, kind, state, title, original, replacement,
        created_at AS created, policy_revision=${link.revision} AS current
        FROM docs.ai_changes WHERE connection_id=${id} ORDER BY state='pending' DESC,created_at DESC LIMIT 100`);
      return {revision:link.revision,policy:link.policy,history,monitoring:!!link.monitoring,
        active:!demo && live && !!await activeLink(tx,who,false),
        nodes:inv.active.filter(n=>allowed.has(n.uid)).map(({uid,name})=>({uid,name}))};
    }
    if (link.revision !== body.revision) return null;
    if (action === "books-off" && !demo) {
      await tx.execute(sql`UPDATE auth.ai_links SET book_policy=NULL, book_revision=gen_random_uuid()
        WHERE connection_id=${id}`);
      return {ok:true};
    }
    const canWrite = !demo && live && !!await activeLink(tx,who,false);
    if (action === "books-review" && !demo && typeof body.change === "string" && uidPattern.test(body.change) &&
        typeof body.decision === "string") {
      if (body.decision === "approve" && !canWrite) return null;
      await reviewChange(tx,stage,link,inv,body.change,body.decision);
      if (body.decision === "approve") await verify(tx,link,who);
      return {ok:true};
    }
    if (action !== "books-preview" && action !== "books-apply") return null;
    const policy = parsePolicy(body.policy, link.uids);
    if (!policy || (!policy.read && policy.create === "off")) return null;
    const scope = scopeNodes(inv,policy);
    const docs = policy.read ? await catalog(tx,inv,link,policy,true) : [];
    const excluded = new Set(policy.exclude);
    policy.pinned = docs.filter(d=>!excluded.has(d.uid)).map(d=>d.uid);
    const proof = hash(JSON.stringify(["runbooks",cookie,owner,id,link.revision,scope,policy,
      docs.map(d=>d.ref)]));
    if (action === "books-preview") return {proof,docs:docs.map(d=>({
      uid:d.uid,title:d.snapshot.title,sections:d.sections
    }))};
    if (!canWrite || proof !== body.proof) return null;
    await verify(tx,link,who);
    await tx.execute(sql`UPDATE auth.ai_links SET book_policy=${JSON.stringify(policy)}::jsonb,
      book_revision=gen_random_uuid() WHERE connection_id=${id}`);
    return {ok:true};
  });
}
