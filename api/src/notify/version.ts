// Whether there is a newer Dorack. Asked once a day, and only where somebody
// switched it on. Nothing is sent along but the request itself.

import { eq } from "drizzle-orm";
import { newer } from "../agents/release.js";
import { db } from "../db/index.js";
import { notifySettings } from "../db/schema.js";
import distribution from "../distribution.json" with { type: "json" };
import { isPlain, lookUp } from "./releases.js";

const HOUR = 60 * 60_000, EVERY = 24 * HOUR;
/** Null for an image that somebody built without a version. Then there is nothing to compare with. */
export const ownVersion = isPlain(distribution.version) ? distribution.version : null;

let nextTry = 0, busy = false;
/** At most once a day, and an hour after it did not work. */
export async function checkVersion(now = Date.now(), look = lookUp) {
  if (busy || !ownVersion || now < nextTry) return;
  busy = true;
  try {
    const [row] = await db.select({ on: notifySettings.versionCheck, at: notifySettings.versionCheckedAt }).from(notifySettings);
    if (!row?.on || row.at && now - row.at.getTime() < EVERY) return;
    nextTry = now + HOUR;
    const found = await look();
    await db.update(notifySettings).set({ versionCheckedAt: new Date(now), ...(found && { versionFound: found }) }).where(eq(notifySettings.id, 1));
    nextTry = 0;
  } catch (e) {
    console.warn("[version] could not look for a newer version:", (e as Error).message);
  } finally {
    busy = false;
  }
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
  on: !!row?.versionCheck, own, newer: own && row?.versionCheck && row.versionFound && newer(row.versionFound.version, own) ? row.versionFound : null });
