// When each of the jobs that run all the time was last done. One that hangs or
// fails every time looks from outside as if all were well.

const MINUTE = 60_000;
const loops = new Map<string, { at: number; every: number }>();

/** `every` is how often it runs, or how long it may take. */
export function loopStarted(name: string, every: number, now = Date.now()) {
  loops.set(name, { at: now, every });
}
export const loopStopped = (name: string) => void loops.delete(name);
export function loopDone(name: string, now = Date.now()) {
  const loop = loops.get(name);
  if (loop) loop.at = now;
}
/** Those that were not done for three minutes, or for three of their rounds. */
export const stuckLoops = (now = Date.now()) => [...loops].filter(([, { at, every }]) => now - at > Math.max(3 * MINUTE, 3 * every)).map(([name]) => name);
