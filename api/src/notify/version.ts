// Whether there is a newer Dorack. Asked once a day where somebody switched it
// on, or when somebody asks. Nothing is sent along but the request itself.

import { and, eq } from "drizzle-orm";
import { newer, type AppRelease } from "../agents/release.js";
import { db } from "../db/index.js";
import { notifySettings } from "../db/schema.js";
import distribution from "../distribution.json" with { type: "json" };
import { installationOf } from "../lib/installation.js";
import { updateBackup } from "../lib/update-backup.js";
import { isPlain, lookUp } from "./releases.js";

const HOUR = 60 * 60_000, EVERY = 24 * HOUR;
/** Null for an image that somebody built without a version. Then there is nothing to compare with. */
export const ownVersion = isPlain(distribution.version) ? distribution.version : null;

/** What the image was built from. Null for one that somebody built. */
const ownCommit = /\/tree\/([0-9a-f]{40})$/.exec(distribution.publicSource)?.[1] ?? null;

const installation = installationOf();
let seen: AppRelease | null = null;
const look = async () => seen = await lookUp(installation === "kubernetes") ?? seen;
/** The last one that was found, also where nobody switched the daily look on. */
export const lastFound = async () => seen ?? (await db.select({ found: notifySettings.versionFound }).from(notifySettings).where(eq(notifySettings.id, 1)))[0]?.found ?? null;
const keep = (found: AppRelease | null, now: number) =>
  db.update(notifySettings).set({ versionCheckedAt: new Date(now), ...(found && { versionFound: found }) }).where(and(eq(notifySettings.id, 1), eq(notifySettings.versionCheck, true)));

let nextTry = 0, busy = false;
/** At most once a day, and an hour after it did not work. */
export async function checkVersion(now = Date.now()) {
  if (busy || !ownVersion || now < nextTry) return;
  busy = true;
  try {
    const [row] = await db.select({ on: notifySettings.versionCheck, at: notifySettings.versionCheckedAt }).from(notifySettings);
    if (!row?.on || row.at && now - row.at.getTime() < EVERY) return;
    nextTry = now + HOUR;
    await keep(await look(), now);
    nextTry = 0;
  } catch (e) {
    console.warn("[version] could not look for a newer version:", (e as Error).message);
  } finally {
    busy = false;
  }
}

/** Right now, whether or not the daily one is on. Only where it is, the bell shows the answer as well. */
export async function lookNow() {
  const found = await look();
  await keep(found, Date.now());
  return found && newer(found.version, ownVersion) ? found : null;
}

let timer: NodeJS.Timeout | null = null;
export function startVersionCheck() {
  timer ??= setInterval(() => void checkVersion(), HOUR / 6);
  void checkVersion();
}
export function stopVersionCheck() {
  if (timer) clearInterval(timer);
  timer = null;
}

export async function switchVersionCheck(on: boolean) {
  await db.insert(notifySettings).values({ id: 1, versionCheck: on }).onConflictDoUpdate({ target: notifySettings.id, set: { versionCheck: on, ...(!on && { versionCheckedAt: null, versionFound: null }) } });
  nextTry = 0;
}

/** What the page shows. `newer` is gone by itself once Dorack was updated. */
export const versionView = (row: typeof notifySettings.$inferSelect | undefined, own = ownVersion) => ({
  on: !!row?.versionCheck, own, installation, commit: ownCommit, overlay: row?.overlay ?? null, backup: updateBackup(), newer: own && row?.versionCheck && row.versionFound && newer(row.versionFound.version, own) ? row.versionFound : null });
