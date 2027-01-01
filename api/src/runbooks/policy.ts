import { sql } from "drizzle-orm";
import { nodes } from "../db/schema.js";
import { linkFrom } from "../lib/client-label.js";
import type { Tx } from "../lib/software-links.js";
import { SUMMARY_POLICY_VERSION, SUMMARY_SCOPE, uidPattern } from "../lib/status-summary.js";
import { summaryState } from "../lib/summary-control.js";
import { excerpt, fingerprint, record, unsafe } from "./excerpt.js";
import type { NodePolicy } from "../ai-nodes/rules.js";
import type { WatchPolicy } from "../usage/ai-view.js";
import type { RunbookRow } from "./loader.js";
import { synchronized, targets } from "./versions.js";

export type Mode = "off" | "propose" | "direct";
export type Policy = {
  read: boolean; create: Mode; edit: Mode; auto: boolean;
  uids: string[]; exclude: string[]; pinned: string[];
};
export type Link = {
  id: string; revision: string; policy: Policy | null; uids: string[]; generation: number;
};
/** The same connection, what it may read of the monitoring and what it may change of the nodes. */
export type ActiveLink = Link & { watch: WatchPolicy | null; watchRevision: string; nodes: NodePolicy | null; nodeRevision: string };
/** With whose it is, and for which app. */
export type OwnedLink = ActiveLink & { owner: string; ownerName: string; uri: string };
type Draft = { uid: string; revision: string; snapshot: RunbookRow };
export type Document = Draft & { ref: string; sections: {title: string; text: string}[] };

const mode = (v: unknown): v is Mode => v === "off" || v === "direct" || v === "propose";
export function ids(v: unknown): v is string[] {
  return Array.isArray(v) && v.length <= 10000 && new Set(v).size === v.length &&
    v.every(s => typeof s === "string" && uidPattern.test(s));
}

export function parsePolicy(input: unknown, allowed: string[]): Policy | null {
  if (!record(input)) return null;
  const { read, create, edit, auto, uids, exclude } = input;
  const scope = new Set(allowed);
  if (typeof read !== "boolean" || !mode(create) || !mode(edit) || typeof auto !== "boolean" ||
      (!read && (edit !== "off" || auto)) || !ids(uids) || !uids.length ||
      uids.some(id => !scope.has(id)) || !ids(exclude)) return null;
  return { read, create, edit, auto, uids: uids.sort(), exclude: exclude.sort(), pinned: [] };
}

/** A connection g with its link l that nobody stopped and that is not over. */
export const linkInUse = sql`l.books AND g.revision=l.revision AND g.approved_generation=l.generation AND l.code_hash IS NULL
      AND l.generation=(SELECT stop_generation FROM auth.summary_control WHERE id=1)
      AND g.scope=${SUMMARY_SCOPE} AND g.policy_version=${SUMMARY_POLICY_VERSION}
      AND g.revoked_at IS NULL AND g.suspended_at IS NULL AND g.expires_at>clock_timestamp()`;

// An AI credential is never accepted by the session-management endpoints.
export async function activeLink(tx: Tx, who: { token: string } | { owner: string; id: string }, lock = true) {
  const [row] = await tx.execute<OwnedLink>(sql`
    SELECT g.id, g.node_uids AS uids, l.generation, l.book_revision AS revision, l.book_policy AS policy,
      l.watch_policy AS watch, l.watch_revision AS "watchRevision", l.node_policy AS nodes, l.node_revision AS "nodeRevision",
      u.id AS owner, u.username AS "ownerName", ${linkFrom} AS uri
    FROM auth.mcp_connections g JOIN auth.ai_links l ON l.connection_id=g.id
    JOIN auth.users u ON u.id=g.issuer_id AND u.role='admin' AND u.suspended_at IS NULL
    WHERE ${linkInUse}
      AND ${"token" in who ? sql`l.access_hash=${who.token} AND l.access_until>clock_timestamp()`
        : sql`g.issuer_id=${who.owner} AND g.id=${who.id}`}
    ${lock ? sql`FOR UPDATE OF g,l FOR SHARE OF u` : sql``}`);
  return row;
}

export async function verify(tx: Tx, link: Link, who: Parameters<typeof activeLink>[1]) {
  if ((await summaryState(tx, "share")).stopGeneration !== link.generation ||
      (await activeLink(tx, who, false))?.revision !== link.revision) throw Error("changed");
}
export async function verifyWatch(tx: Tx, link: Pick<ActiveLink, "generation" | "watchRevision">, who: Parameters<typeof activeLink>[1]) {
  if ((await summaryState(tx, "share")).stopGeneration !== link.generation ||
      (await activeLink(tx, who, false))?.watchRevision !== link.watchRevision) throw Error("changed");
}

export async function verifyNodes(tx: Tx, link: Pick<ActiveLink, "generation" | "nodeRevision">, who: Parameters<typeof activeLink>[1]) {
  if ((await summaryState(tx, "share")).stopGeneration !== link.generation ||
      (await activeLink(tx, who, false))?.nodeRevision !== link.nodeRevision) throw Error("changed");
}

export async function inventory(tx: Tx) {
  const rows = await tx.select({id:nodes.id, name:nodes.name, uid:nodes.uid, archived:nodes.archivedAt})
    .from(nodes).orderBy(nodes.uid).for("share");
  // What an AI added and somebody undid is no name of theirs, or it would hide runbooks for good.
  const undone = new Set((await tx.execute<{ uid: string }>(sql`SELECT node_uid AS uid FROM inventory.ai_changes WHERE kind='create' AND state='reverted' AND node_uid IS NOT NULL`)).map(row => row.uid));
  const active = rows.filter(n => !n.archived);
  return { active, privateNames: rows.filter(n => !n.archived || !undone.has(n.uid)).flatMap(n => [n.id, n.uid, n.name]) };
}

export type Inventory = Awaited<ReturnType<typeof inventory>>;
export function scopeNodes(inv: Inventory, p: Policy) {
  const allowed = new Set(p.uids);
  const rows = inv.active.filter(n => allowed.has(n.uid));
  if (!rows.length || rows.length !== allowed.size) throw Error("changed");
  return rows;
}

export async function draftByUid(tx: Tx, uid?: string, allowed?: string[]) {
  return tx.execute<Draft>(sql`SELECT version_uid AS uid, draft_revision AS revision,
    jsonb_build_object('id',id,'title',title,'category',category,'status',status,
      'summary',summary,'markdown',markdown,'nodeRefs',node_refs,'meta',meta) AS snapshot
    FROM docs.runbooks WHERE ${uid ? sql`version_uid=${uid}` : sql`octet_length(markdown)<=131072`}
    ${allowed ? sql`AND jsonb_array_length(node_refs)>0 AND node_refs <@ ${JSON.stringify(allowed)}::jsonb` : sql``}
    ORDER BY version_uid FOR SHARE`);
}

export function safeSections(row: RunbookRow, names: string[]) {
  if (!row.title.trim() || row.title === row.id || row.title.length > 180 || unsafe(row.title, names)) return null;
  const parsed = excerpt(row.markdown);
  const sections = parsed.sections.map(({ title, text }) => ({ title, text }));
  if (parsed.unsupported || !sections.length || JSON.stringify(sections).length > 32000 ||
      sections.some(s => unsafe(s.title, names) || unsafe(s.text, names))) return null;
  return sections;
}

// Preview and the tools use the same projection. The preview additionally
// returns local identities so that the operator can opt documents out.
export async function catalog(tx: Tx, inv: Inventory, link: Link, policy: Policy, preview = false) {
  const allowed = new Set(scopeNodes(inv, policy).map(n => n.id));
  const pinned = new Set(policy.pinned);
  const excluded = new Set(policy.exclude);
  const docs: Document[] = [];
  for (const draft of await draftByUid(tx,undefined,[...allowed])) {
    if (!preview && (excluded.has(draft.uid) || (!policy.auto && !pinned.has(draft.uid)))) continue;
    const row = draft.snapshot;
    const ids = targets(row);
    if (!row.nodeRefs.length || !ids.length || ids.some(id => !allowed.has(id))) continue;
    const sections = safeSections(row, inv.privateNames);
    if (!sections || !await synchronized(draft)) continue;
    const ref = fingerprint(JSON.stringify([link.id, link.revision, draft.uid, draft.revision]));
    docs.push({...draft, ref, sections});
  }
  return docs;
}
