// Since when Dorack has been there to hear a signal. While it was off, or its
// database was gone, a job may have said that it ended, and nobody knows.

import { db } from "../db/index.js";
import { monitoringSettings } from "../db/schema.js";

/** For so long curl keeps trying, so a restart that is shorter loses nothing. */
const SHORT = 25_000;
const WRITE_MS = 10_000;
let since = 0, seen = 0, written = 0;
/** Also false after the clock was set back. */
const soonAfter = (now: number, before: number) => Math.abs(now - before) <= SHORT;

/** One round. It counts only if all of it worked. */
export async function listen(round: (since: number) => Promise<void>, now = Date.now()) {
  if (!since) {
    const [row] = await db.select({ since: monitoringSettings.listeningSince, seen: monitoringSettings.listeningSeen }).from(monitoringSettings);
    since = row?.since && row.seen && soonAfter(now, row.seen.getTime()) ? row.since.getTime() : now;
    // A computer that slept comes back without a start.
  } else if (!soonAfter(now, seen)) since = now;
  await round(since);
  seen = now;
  if (now - written >= WRITE_MS) await write();
}

async function write() {
  const set = { listeningSince: new Date(since), listeningSeen: new Date(seen) };
  await db.insert(monitoringSettings).values({ id: 1, ...set }).onConflictDoUpdate({ target: monitoringSettings.id, set });
  written = seen;
}

/** The last word before it stops. */
export async function stopListening() {
  if (seen) await write();
  since = seen = written = 0;
}
