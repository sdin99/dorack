import { randomUUID } from "node:crypto";
import { lstat, unlink } from "node:fs/promises";
import { eq, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { runbooks } from "../db/schema.js";
import { emitEvent } from "../events.js";
import { env } from "../lib/env.js";
import { treeLockKey, withLock } from "../lib/locks.js";
import type { Tx } from "../lib/software-links.js";
import { defaultMeta, type RunbookRow } from "./loader.js";
import { fingerprint, literalParagraph, replaceParagraph, unsafe } from "./excerpt.js";
import { catalog, draftByUid, safeSections, scopeNodes, type Inventory, type Link } from "./policy.js";
import { synchronized } from "./versions.js";
import { pathForId, writeRow } from "./writer.js";

type Draft = { uid: string; revision: string; snapshot: RunbookRow };
type Stage = (next: RunbookRow, previous?: Draft) => Promise<Draft>;
type Change = {
  id: string; kind: "create" | "edit"; title: string; original: string; replacement: string;
  runbook_uid: string | null; base_revision: string | null; policy_revision: string;
  state: "pending" | "applied" | "rejected" | "reverted"; applied_revision: string | null;
};

// Same tree lock as manual saves, repository sync and the watcher. A failed
// transaction must not turn into a successful write on the next watcher tick.
export function withBooks<T>(fn: (tx: Tx, stage: Stage) => Promise<T>) {
  return withLock(treeLockKey(env.RUNBOOKS_DIR), async () => {
    let staged: { draft: Draft; previous?: Draft } | undefined;
    let result: T;
    try {
      result = await db.transaction(tx => fn(tx, async (row, previous) => {
        if (staged) throw Error("multiple changes");
        if (previous) {
          if (!await synchronized(previous)) throw Error("changed");
          await tx.update(runbooks).set({markdown:row.markdown, updatedAt:new Date()}).where(eq(runbooks.id,row.id));
        } else {
          const exists = await lstat(pathForId(env.RUNBOOKS_DIR, row.id)).then(() => true,
            (err: NodeJS.ErrnoException) => { if (err.code !== "ENOENT") throw err; return false; });
          if (exists) throw Error("changed");
          await tx.insert(runbooks).values(row);
        }
        const [draft] = await tx.execute<Draft>(sql`SELECT version_uid AS uid, draft_revision AS revision
          FROM docs.runbooks WHERE id=${row.id}`);
        draft.snapshot = row;
        await writeRow(env.RUNBOOKS_DIR, row);
        staged = {draft,previous};
        if (!await synchronized(draft)) throw Error("round trip");
        return draft;
      }));
    } catch (err) {
      if (staged) {
        const {draft,previous} = staged;
        if (previous) await writeRow(env.RUNBOOKS_DIR, previous.snapshot);
        else await unlink(pathForId(env.RUNBOOKS_DIR, draft.snapshot.id));
      }
      throw err;
    }
    if (staged) emitEvent({type:"runbook.changed",id:staged.draft.snapshot.id});
    return result;
  });
}

function checkText(text: string, inv: Inventory) {
  if (!text.trim() || text.length > 4000 || unsafe(text, inv.privateNames) ||
      text.split("\n\n").some(p => !literalParagraph(p))) throw Error("invalid text");
}

async function changedRow(tx: Tx, link: Link, inv: Inventory, change: Change, undo = false) {
  const p = link.policy;
  const text = undo ? change.original : change.replacement;
  if (!undo) {
    if (!p || p[change.kind] === "off" || change.policy_revision !== link.revision) throw Error("changed");
    checkText(text, inv);
  }
  if (change.kind === "create" && p && !undo) {
    const row: RunbookRow = {
      id:"ai-"+randomUUID(), title:change.title, markdown:text, nodeRefs:scopeNodes(inv,p).map(n=>n.id),
      category:"task", status:"planned", summary:"", meta:defaultMeta()
    };
    if (!safeSections(row, inv.privateNames)) throw Error("invalid");
    return {row};
  }
  if (!change.runbook_uid || change.kind !== "edit") throw Error("missing");
  const [doc] = undo ? await draftByUid(tx,change.runbook_uid) :
    (await catalog(tx,inv,link,p!)).filter(d=>d.uid===change.runbook_uid);
  if (!doc || doc.revision !== (undo ? change.applied_revision : change.base_revision) ||
      !literalParagraph(text)) throw Error("changed");
  const before = undo ? change.replacement : change.original;
  const markdown = replaceParagraph(doc.snapshot.markdown,before,text);
  if (!markdown || replaceParagraph(markdown,text,before) !== doc.snapshot.markdown) throw Error("ambiguous");
  const row = {...doc.snapshot,markdown};
  if (!undo && !safeSections(row,inv.privateNames)) throw Error("invalid");
  return {row,previous:doc};
}

async function apply(tx: Tx, stage: Stage, change: Change, next: {row: RunbookRow; previous?: Draft}) {
  const saved = await stage(next.row,next.previous);
  await tx.execute(sql`UPDATE docs.ai_changes SET state='applied',runbook_uid=${saved.uid},
    applied_revision=${saved.revision} WHERE id=${change.id}`);
}

export async function requestChange(tx: Tx, stage: Stage, link: Link, inv: Inventory,
  kind: Change["kind"], args: Record<string,string>) {
  const p = link.policy!;
  const request = fingerprint(args.request_id);
  const payload = fingerprint(JSON.stringify([link.revision,kind,Object.entries(args).sort()]));
  const [prior] = await tx.execute(sql`SELECT payload_hash,state FROM docs.ai_changes
    WHERE connection_id=${link.id} AND request_hash=${request}`);
  if (prior) {
    if (prior.payload_hash !== payload) throw Error("conflict");
    return {state:prior.state};
  }
  const doc = kind === "edit" ? (await catalog(tx,inv,link,p)).find(d=>d.ref===args.ref) : undefined;
  if (kind === "edit" && (!doc || args.before === args.after ||
      !doc.sections.some(s => s.text.split("\n\n").includes(args.before)))) throw Error("changed");
  if (kind === "create" && (!literalParagraph(args.title) || args.title.includes("\n"))) throw Error("invalid");
  const [change] = await tx.execute<Change>(sql`INSERT INTO docs.ai_changes
    (connection_id,policy_revision,request_hash,payload_hash,kind,state,runbook_uid,base_revision,title,original,replacement)
    VALUES (${link.id},${link.revision},${request},${payload},${kind},'pending',${doc?.uid ?? null},
      ${doc?.revision ?? null},${doc?.snapshot.title ?? args.title},${args.before ?? ""},${args.after ?? args.text})
    RETURNING *`);
  const next = await changedRow(tx,link,inv,change);
  if (p[kind] === "propose") return {state:"pending"};
  await apply(tx,stage,change,next);
  return {state:"applied",title:next.row.title};
}

// Rejection and rollback are local owner actions, available after revocation.
// Approval is a new write and requires the original, still-live permission.
export async function reviewChange(tx: Tx, stage: Stage, link: Link, inv: Inventory, id: string, decision: string) {
  const [change] = await tx.execute<Change>(sql`SELECT * FROM docs.ai_changes
    WHERE id=${id} AND connection_id=${link.id} FOR UPDATE`);
  if (!change) throw Error("missing");
  if (decision === "undo" && change.state === "applied") {
    const next = await changedRow(tx,link,inv,change,true);
    await stage(next.row,next.previous);
    await tx.execute(sql`UPDATE docs.ai_changes SET state='reverted' WHERE id=${id}`);
  } else if (change.state === "pending" && decision === "reject") {
    await tx.execute(sql`UPDATE docs.ai_changes SET state='rejected' WHERE id=${id}`);
  } else if (change.state === "pending" && decision === "approve" && link.policy?.[change.kind] === "propose") {
    await apply(tx,stage,change,await changedRow(tx,link,inv,change));
  } else throw Error("changed");
}
