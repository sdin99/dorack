// Looks all the time whether a job is late. Signals come in through routes/agent.ts.

import { env } from "../lib/env.js";
import { loopDone, loopStarted, loopStopped } from "../lib/loops.js";
import { listen, stopListening } from "./listening.js";
import { lookAtJobs } from "./store.js";

const EVERY_MS = 5_000;
let timer: NodeJS.Timeout | null = null, running: Promise<void> | null = null;

export function startJobs() {
  if (timer || !env.HEALTH_ENABLED) return;
  loopStarted("jobs", EVERY_MS);
  timer = setInterval(look, EVERY_MS);
  look();
}

function look() {
  running ??= listen(lookAtJobs).then(() => loopDone("jobs"), e => console.error("[jobs] round failed:", e)).finally(() => { running = null; });
}

export async function stopJobs() {
  loopStopped("jobs");
  if (!timer) return;
  clearInterval(timer);
  timer = null;
  await running;
  await stopListening().catch(() => {});
}
