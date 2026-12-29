// File ↔ DB sync. Two phases:
//   1. initialScan() — on boot, scan RUNBOOKS_DIR and reconcile DB rows
//      (upsert every file, delete rows whose files have disappeared).
//   2. startWatcher() — chokidar reacts to add/change/unlink at runtime so
//      external edits (vim, AI agents, git pull) flow into DB automatically.
//
// API writes go through writer.ts which triggers the watcher too — the row
// upsert happens twice but it's idempotent. Avoids two write paths to DB.

import { lstat, readdir, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import chokidar, { type FSWatcher } from "chokidar";
import { eq, notInArray } from "drizzle-orm";
import { db } from "../db/index.js";
import { runbooks } from "../db/schema.js";
import { withLock, treeLockKey } from "../lib/locks.js";
import { env } from "../lib/env.js";
import { loadFile, idFromPath, defaultMeta, type RunbookRow, type RunbookMeta } from "./loader.js";
import { writeRow, pathForId } from "./writer.js";
import { emitEvent } from "../events.js";

let watcher: FSWatcher | null = null;

async function upsertRow(row: RunbookRow): Promise<void> {
  await db
    .insert(runbooks)
    .values({
      id: row.id,
      title: row.title,
      category: row.category,
      status: row.status,
      summary: row.summary,
      markdown: row.markdown,
      nodeRefs: row.nodeRefs,
      meta: row.meta,
    })
    .onConflictDoUpdate({
      target: runbooks.id,
      set: {
        title: row.title,
        category: row.category,
        status: row.status,
        summary: row.summary,
        markdown: row.markdown,
        nodeRefs: row.nodeRefs,
        meta: row.meta,
        updatedAt: new Date(),
      },
    });
}

async function loadAndUpsert(filePath: string): Promise<void> {
  try {
    const row = await loadFile(filePath);
    await upsertRow(row);
    emitEvent({ type: "runbook.changed", id: row.id });
  } catch (e) {
    console.warn(`[runbooks] failed to sync ${filePath}:`, (e as Error).message);
  }
}

// The row as its file is now. Call it under the tree lock before writing: a
// pull or another program may have changed the file since the last poll, and
// a save built on the older row would quietly undo that. Keep the last good
// row readable, but never use it to replace a missing or unreadable file.
export async function currentRow(id: string) {
  const read = async () => (await db.select().from(runbooks).where(eq(runbooks.id, id)))[0];
  const row = await read();
  if (!row) return undefined;
  const file = pathForId(env.RUNBOOKS_DIR, id);
  let disk: RunbookRow;
  try {
    if (!(await lstat(file)).isFile()) return null;
    disk = await loadFile(file);
  } catch {
    return null;
  }
  const { createdAt, updatedAt, revision, ...known } = row;
  if (isDeepStrictEqual(JSON.parse(JSON.stringify(disk)), known)) return row;
  await upsertRow(disk);
  emitEvent({ type: "runbook.changed", id });
  return read();
}

async function deleteById(id: string): Promise<void> {
  await db.delete(runbooks).where(eq(runbooks.id, id));
  emitEvent({ type: "runbook.deleted", id });
}

async function fileExists(p: string): Promise<boolean> {
  try { await stat(p); return true; } catch { return false; }
}

export async function initialScan(): Promise<void> {
  const dir = env.RUNBOOKS_DIR;
  await mkdir(dir, { recursive: true });

  // Migration step: any DB row without a file on disk gets exported to a
  // .md file. Covers two cases: the seed welcome runbook on first boot, and
  // upgrade from DB-only storage (every existing row materializes as a file).
  // After this step, every DB row corresponds 1:1 to a file, and the orphan
  // delete below becomes harmless.
  const dbRows = await db.select().from(runbooks);
  let migrated = 0;
  const exportFailures: string[] = [];
  for (const r of dbRows) {
    if (await fileExists(pathForId(dir, r.id))) continue;
    try {
      const meta: RunbookMeta = { ...defaultMeta(), ...((r.meta ?? {}) as Record<string, unknown>) };
      await writeRow(dir, {
        id: r.id, title: r.title, category: r.category, status: r.status,
        summary: r.summary ?? "",
        markdown: r.markdown, nodeRefs: (r.nodeRefs as string[]) ?? [],
        meta,
      });
      migrated += 1;
    } catch (e) {
      exportFailures.push(r.id);
      console.warn(`[runbooks] migration write failed for ${r.id}:`, (e as Error).message);
    }
  }
  if (migrated > 0) console.log(`[runbooks] migrated ${migrated} DB row(s) to .md files`);

  const entries = await readdir(dir);
  const mdFiles = entries.filter((f) => f.endsWith(".md") && !f.startsWith("."));
  // A transient export failure must not cascade-delete immutable versions.
  const ids: string[] = exportFailures.slice();
  for (const f of mdFiles) {
    const filePath = path.join(dir, f);
    await loadAndUpsert(filePath);
    ids.push(idFromPath(filePath));
  }
  // Drop DB rows whose files are gone. After the migration above this only
  // happens if the operator deleted a .md between sessions.
  const keep = ids.length > 0 ? ids : ["__none__"];
  await db.delete(runbooks).where(notInArray(runbooks.id, keep));
  console.log(`[runbooks] initial scan: ${mdFiles.length} file(s) in ${dir}`);
}

export function startWatcher(): void {
  if (watcher) return;
  const dir = env.RUNBOOKS_DIR;
  watcher = chokidar.watch(dir, {
    ignored: (p) => path.basename(p).startsWith(".") || p.endsWith(".tmp"),
    ignoreInitial: true,
    persistent: true,
    depth: 0,
    // inotify on k8s hostPath / NFS is unreliable (events drop silently),
    // so fall back to polling. 500ms is the sweet spot — fast enough that
    // AI / external edits feel live, cheap enough for ~hundreds of files.
    usePolling: true,
    interval: 500,
    binaryInterval: 1000,
    // awaitWriteFinish off: runbook files are small text and our writer
    // already uses an atomic tmp→rename, so chunked-write reads aren't a
    // realistic risk; the extra 200ms it adds is the bulk of perceived lag.
  });
  // A delayed unlink must never delete the versions of a recreated document.
  // Recheck under the same lock used by Git, edits and version confirmation.
  const rescan = (file: string) => {
    if (!file.endsWith(".md")) return;
    void withLock(treeLockKey(dir), async () => {
      try { await stat(file); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        await deleteById(idFromPath(file));
        return;
      }
      await loadAndUpsert(file);
    }).catch(() => console.warn("[runbooks] watcher refresh failed"));
  };
  watcher.on("add", rescan);
  watcher.on("change", rescan);
  watcher.on("unlink", rescan);
  watcher.on("error", (e) => console.warn("[runbooks] watcher error:", e));
  console.log(`[runbooks] watching ${dir} (polling)`);
}

export async function stopWatcher(): Promise<void> {
  if (!watcher) return;
  await watcher.close();
  watcher = null;
}
