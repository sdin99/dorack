// Tells a service outside, once a minute, that Dorack is at work. When Dorack
// stops, so does the signal, and that service sends the message. Healthchecks
// and Uptime Kuma both take a request to an address of their own for this.

import { eq, isNotNull } from "drizzle-orm";
import { db } from "../db/index.js";
import { notifySettings } from "../db/schema.js";
import { stuckLoops } from "../lib/loops.js";
import { seal, unseal } from "../lib/seal.js";
import { sendPulse } from "./signal.js";
import { webhookUrl } from "./webhook.js";

const EVERY_MS = 60_000;
const PULSE = "pulse address";
/** Whoever knows the address can keep the service quiet. So it is sealed, and only its host is shown. */
export const pulseAddress = webhookUrl;
const hostOf = (address: string | null) => address && new URL(address).host;

let timer: NodeJS.Timeout | null = null, busy = false;
export function startPulse() {
  timer ??= setInterval(() => void beat(), EVERY_MS);
}
export function stopPulse() {
  if (timer) clearInterval(timer);
  timer = null;
}

export async function beat(now = new Date(), stuck = stuckLoops()) {
  if (busy) return;
  busy = true;
  try {
    // Saving this is also what shows that the database takes something.
    const [row] = await db.update(notifySettings).set({ pulseTriedAt: now }).where(isNotNull(notifySettings.pulse)).returning();
    if (!row) return;
    const address = unseal(PULSE, row.pulse);
    // Silence is the message, so there is no signal while something hangs.
    if (stuck.length) console.warn("[pulse] no signal, because this hangs:", stuck.join(", "));
    const got = stuck.length ? { ok: false as const, error: "stuck" } : address ? await sendPulse(address) : { ok: false as const, error: "unreadable" };
    // It may have been changed or removed meanwhile.
    await db.update(notifySettings).set(got.ok ? { pulseSentAt: new Date(), pulseFailingSince: null, pulseError: null }
      : { pulseFailingSince: row.pulseFailingSince ?? now, pulseError: got.error }).where(eq(notifySettings.pulse, row.pulse!));
    if (!got.ok && !stuck.length && got.error !== row.pulseError) console.warn("[pulse]", got.error);
  } catch (e) {
    console.error("[pulse] failed:", e);
  } finally {
    busy = false;
  }
}

/** After the first signal arrived there. Null removes it. */
export async function savePulse(address: string | null) {
  const set = { pulse: address && seal(PULSE, address), pulseTriedAt: null, pulseSentAt: address ? new Date() : null, pulseFailingSince: null, pulseError: null };
  await db.insert(notifySettings).values({ id: 1, ...set }).onConflictDoUpdate({ target: notifySettings.id, set });
}

export const pulseView = (row: typeof notifySettings.$inferSelect | undefined) => row?.pulse ? {
  host: hostOf(unseal(PULSE, row.pulse)), sentAt: row.pulseSentAt, failing: row.pulseFailingSince && { since: row.pulseFailingSince, error: row.pulseError } } : null;
