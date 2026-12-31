import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { inArray, sql } from "drizzle-orm";
import { isDeepStrictEqual } from "node:util";
import { lstat } from "node:fs/promises";
import { db } from "../db/index.js";
import { nodes } from "../db/schema.js";
import { note } from "../lib/activity.js";
import { env } from "../lib/env.js";
import { treeLockKey, withLock } from "../lib/locks.js";
import type { Tx } from "../lib/software-links.js";
import { loadFile, type RunbookRow } from "./loader.js";
import { pathForId } from "./writer.js";
import { checkedCopy, excerpt, fingerprint, record, simulate, type Preparation } from "./excerpt.js";

type Binding = { id: string; uid: string | null; name: string };
type Draft = { uid: string; revision: string; snapshot: RunbookRow };
type Version = { version: number; snapshot: RunbookRow; bindings: Binding[]; blocks: string[]; hash: string };
type Saved = { revision: string; copy: Preparation };

const unavailable = { error: "unavailable" };
const conflict = { error: "changed" };
const invalid = { error: "invalid" };
export const versionRoutes = new Hono().basePath("/:id/versions");
versionRoutes.onError((_error, c) => c.json(unavailable, 503));
versionRoutes.use("*", async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  const site = c.req.header("sec-fetch-site");
  if (c.get("auth")?.kind !== "session" || c.req.header("authorization") !== undefined ||
      c.req.header("x-dorack-ui") !== "runbooks" || (site && site !== "same-origin") ||
      c.req.url.includes("?") ||
      (c.req.method === "POST" && c.req.header("content-type") !== "application/json")) {
    return c.json({ error: "session_required" }, 403);
  }
  const id = c.req.param("id");
  if (!id || id.startsWith(".") || /[\\/:\x00-\x1f]/.test(id) || id.length > 256) return c.json(invalid, 400);
  await next();
});
versionRoutes.use("*", bodyLimit({ maxSize: 128 * 1024, onError: c => c.json(invalid, 413) }));

// Keep the working tree stable through review. The row lock serializes
// confirmation, preview and preparation against concurrent DB updates.
function review<T>(id: string, fn: (tx: Tx, draft: Draft | undefined, head: number) => Promise<T>) {
  return withLock("runbook:" + id, () => withLock(treeLockKey(env.RUNBOOKS_DIR), () => db.transaction(async tx => {
    const [row] = await tx.execute<Draft>(sql`
      SELECT version_uid AS uid, draft_revision AS revision,
        jsonb_build_object('id', id, 'title', title, 'summary', summary, 'status', status,
          'category', category, 'markdown', markdown, 'nodeRefs', node_refs, 'meta', meta) AS snapshot
      FROM docs.runbooks WHERE id=${id} FOR UPDATE`);
    if (!row) return fn(tx, undefined, 0);
    const [current] = await tx.execute<{ head: number }>(sql`SELECT coalesce(max(version),0) AS head
      FROM docs.runbook_versions WHERE runbook_uid=${row.uid}`);
    return fn(tx, row, current.head);
  })));
}

export async function synchronized(draft: Draft) {
  const file = pathForId(env.RUNBOOKS_DIR, draft.snapshot.id);
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return false;
    const disk = await loadFile(file);
    return isDeepStrictEqual(JSON.parse(JSON.stringify(disk)), draft.snapshot);
  } catch {
    return false;
  }
}

export function targets(row: RunbookRow) {
  const ids = new Set(row.nodeRefs);
  for (const m of row.markdown.matchAll(/\[\[(node:)?([\w/-]+)\]\]|dorack-node:([\w/-]+)/g)) {
    if (m[3] || m[1] || !m[2].startsWith("rb-")) ids.add(m[3] ?? m[2]);
  }
  return [...ids].sort();
}

async function bindings(tx: Tx, doc: RunbookRow) {
  const ids = targets(doc);
  if (!ids.length) return [];
  if (ids.length > 10000) throw new Error("too_many_references");
  const rows = await tx.select({ id: nodes.id, uid: nodes.uid, name: nodes.name, archived: nodes.archivedAt })
    .from(nodes).where(inArray(nodes.id, ids)).orderBy(nodes.id).for("share");
  const byId = new Map(rows.map(row => [row.id, row]));
  return ids.map(id => {
    const node = byId.get(id);
    return { id, uid: node && !node.archived ? node.uid : null, name: node?.name ?? id };
  });
}

async function versionAt(tx: Tx, uid: string, number: number) {
  const [version] = await tx.execute<Version>(sql`SELECT version, snapshot, bindings, blocks, content_sha256 AS hash
    FROM docs.runbook_versions WHERE runbook_uid=${uid} AND version=${number}`);
  return version;
}

async function savedCopy(tx: Tx, uid: string, version: number, owner: string) {
  const [saved] = await tx.execute<Saved>(sql`SELECT revision, copy FROM docs.runbook_preparations
    WHERE runbook_uid=${uid} AND version=${version} AND owner_id=${owner}`);
  return saved ?? null;
}

async function verifyTargets(tx: Tx, version: Version, draft: Draft) {
  if (!isDeepStrictEqual(targets(version.snapshot), targets(draft.snapshot))) return null;
  const current = await bindings(tx, version.snapshot);
  if (current.some((item, i) => !item.uid || item.uid !== version.bindings[i]?.uid)) return null;
  return [...new Set([...current, ...version.bindings].flatMap(item => [item.id, item.name, item.uid!]))];
}

versionRoutes.get("/", async c => review(c.req.param("id"), async (tx, draft, head) => {
  if (!draft) return c.json({ error: "missing" }, 404);
  const versions = await tx.execute(sql`SELECT version, snapshot->>'title' AS title, confirmed_at AS confirmed,
    content_sha256 AS hash, draft_revision = ${draft.revision} AS matches
    FROM docs.runbook_versions WHERE runbook_uid=${draft.uid} ORDER BY version DESC`);
  return c.json({ ...draft, head, versions });
}));

versionRoutes.post("/", async c => {
  const input: unknown = await c.req.json().catch(() => null);
  if (!record(input) || Object.keys(input).some(k => !["uid", "revision", "head"].includes(k))) return c.json(invalid, 400);
  return review(c.req.param("id"), async (tx, draft, head) => {
    if (!draft || input.uid !== draft.uid || input.revision !== draft.revision || input.head !== head) {
      return c.json(conflict, 409);
    }
    if (!await synchronized(draft)) return c.json({ error: "sync" }, 409);
    const snapshot = draft.snapshot;
    if (!snapshot.title.trim() || !snapshot.markdown.trim()) return c.json({ error: "empty" }, 422);
    const before = head && await versionAt(tx, draft.uid, head);
    const bound = await bindings(tx, snapshot);
    if (before && isDeepStrictEqual(before.snapshot, snapshot) && isDeepStrictEqual(before.bindings, bound)) {
      return c.json({ version: head });
    }
    const { blocks } = excerpt(snapshot.markdown);
    await tx.execute(sql`INSERT INTO docs.runbook_versions
      (runbook_uid, version, draft_revision, snapshot, content_sha256, blocks, bindings, confirmed_by)
      VALUES (${draft.uid}, ${head + 1}, ${draft.revision}, ${JSON.stringify(snapshot)}::jsonb,
        ${fingerprint(snapshot.markdown)}, ${JSON.stringify(blocks)}::jsonb,
        ${JSON.stringify(bound)}::jsonb, ${c.get("user").id})`);
    // A new version must never inherit a previously reviewed excerpt.
    await tx.execute(sql`DELETE FROM docs.runbook_preparations WHERE runbook_uid=${draft.uid}`);
    note(c, "book.confirm", snapshot.title, { text: "v" + (head + 1) });
    return c.json({ version: head + 1 }, 201);
  });
});

versionRoutes.get("/:version", async c => {
  const n = Number(c.req.param("version"));
  return review(c.req.param("id"), async (tx, draft, head) => {
    if (!draft || !Number.isInteger(n) || n < 1 || n > head) return c.json({ error: "missing" }, 404);
    const row = await versionAt(tx, draft.uid, n);
    const { sections, removed, unsupported } = excerpt(row.snapshot.markdown);
    const current = n === head;
    const ready = current && !!await verifyTargets(tx, row, draft);
    const saved = current ? await savedCopy(tx, draft.uid, n, c.get("user").id) : null;
    return c.json({ uid: draft.uid, head, ...row, ready, sections, removed, unsupported, saved });
  });
});

versionRoutes.post("/:version/:action", async c => {
  const n = Number(c.req.param("version"));
  const action = c.req.param("action");
  const input: unknown = await c.req.json().catch(() => null);
  if (!record(input) || !["preview", "prepare", "clear"].includes(action) ||
      Object.keys(input).some(k => !["uid", "revision", "copy", "query"].includes(k))) return c.json(invalid, 400);
  if ((action !== "preview" && "query" in input) || (action === "clear" && "copy" in input)) {
    return c.json(invalid, 400);
  }
  const owner = c.get("user").id;
  return review(c.req.param("id"), async (tx, draft, head) => {
    if (!draft || draft.uid !== input.uid || !head || head !== n) return c.json(conflict, 409);
    const saved = await savedCopy(tx, draft.uid, n, owner);
    if ((saved?.revision ?? null) !== input.revision) return c.json(conflict, 409);
    if (action === "clear") {
      await tx.execute(sql`DELETE FROM docs.runbook_preparations WHERE runbook_uid=${draft.uid} AND owner_id=${owner}`);
      return c.json({ cleared: true });
    }
    const version = await versionAt(tx, draft.uid, n);
    const names = await verifyTargets(tx, version, draft);
    if (!names) return c.json({ error: "bindings" }, 409);
    if (!await synchronized(draft)) return c.json({ error: "sync" }, 409);
    const source = excerpt(version.snapshot.markdown);
    const copy = checkedCopy(input.copy, source.sections, names);
    if (!copy || source.unsupported) return c.json(invalid, 422);
    if (copy === "unsafe") return c.json({ error: "unsafe" }, 422);
    if (action === "preview") {
      if (typeof input.query !== "string" || input.query.length > 120) return c.json(invalid, 400);
      return c.json({ result: simulate(copy, input.query) });
    }
    const [prepared] = await tx.execute(sql`INSERT INTO docs.runbook_preparations
        (runbook_uid, version, owner_id, copy) VALUES
        (${draft.uid}, ${n}, ${owner}, ${JSON.stringify(copy)}::jsonb)
      ON CONFLICT (runbook_uid, owner_id) DO UPDATE SET version=excluded.version, copy=excluded.copy,
        revision=gen_random_uuid(), updated_at=clock_timestamp() RETURNING revision, copy`);
    return c.json(prepared);
  });
});
