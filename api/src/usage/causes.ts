// What may have caused an event, and why we think so. Pure.
//
// `sure` is only for what the signs say themselves: an exit code, a server that
// said it was shutting down, a host that went away with everything on it. The
// rest are signs that fit. When nothing fits, there is no cause at all.

import { isJob, type EventKind, type Values } from "./events.js";
import type { Reason } from "../notify/message.js";

export const CAUSES = ["above", "stopped", "agent", "oom", "killed", "asked", "crashed", "memory", "disk", "cpu", "shared", "reboot"] as const;
export type CauseKey = typeof CAUSES[number];
export type Why =
  | { key: "cpu" | "mem" | "disk"; value: number; usual?: number; name?: string }
  | { key: "grew" | "killed" | "exit" | "together" | "earlier"; value: number }
  | { key: "holds" | "uses" | "notKilled" | "timeout" | "boot" | "said" | "agentSaid" | "answers" | "noWord" };
export interface Cause {
  key: CauseKey; sure: boolean; why: Why[];
  /** What happened there, for `above`. The name is the one it had then. */
  node?: { uid: string; name: string; kind: EventKind; eventId?: string };
}

export interface Signs {
  kind: EventKind;
  reason?: Reason | null;
  /** The machine just before, what is usual there, and by how much its memory rose within 40 minutes. */
  last?: Values; usual?: Values; grew?: number;
  /** Which disk that is, if it is not the one of the system. */
  disk?: string;
  /** How many programs Linux ended for want of memory around that time. */
  killed?: number;
  boot?: boolean;
  /** Its agent is silent, but the machine still answers. */
  answers?: boolean;
  /** Something it runs on or uses, where something happened before. */
  above?: NonNullable<Cause["node"]> & { how: "holds" | "uses"; before: number };
  /** Servers that went silent within the same minute and have nothing to do with each other on the map. */
  together?: number;
}

/** Further apart than this, what a machine runs on explains nothing for certain. */
const SOON = 10;
export const FULL = { cpu: [95, 20], mem: [95, 10], disk: [99, 1] } as const;

export function causesOf({ kind, reason, last = {}, usual = {}, disk, grew = 0, killed = 0, boot, answers, above, together = 0 }: Signs): Cause[] {
  if (kind === "maintenance" || isJob(kind)) return [];
  const list: Cause[] = [], add = (key: CauseKey, sure: boolean, ...why: (Why | false | undefined)[]) => list.push({ key, sure, why: why.filter(one => !!one) });
  // A value counts only when it is known not to be what this machine always shows.
  const odd = (of: keyof typeof FULL) => (last[of] ?? 0) >= FULL[of][0] && usual[of] !== undefined && last[of]! - usual[of]! >= FULL[of][1];
  const value = (of: keyof typeof FULL): Why | undefined => last[of] === undefined ? undefined : { key: of, value: last[of]!, ...(usual[of] !== undefined && { usual: usual[of]! }), ...(of === "disk" && disk && { name: disk }) };

  if (above) {
    const { how, before, ...node } = above;
    add("above", how === "holds" && before <= SOON && ["lost", "stopped", "boot"].includes(node.kind), { key: how }, before > 0 && { key: "earlier", value: before });
    list[0].node = node;
  }
  if (kind === "stopped") add("stopped", true, { key: "said" });
  else if (kind === "quit") add("agent", true, { key: "agentSaid" });
  else if (kind === "lost" && answers) add("agent", true, { key: "answers" });
  else {
    const exit = reason?.name === "containerExited" ? Number(reason.value) : 0;
    if (exit === 137 && killed) add("oom", false, { key: "exit", value: exit }, { key: "killed", value: killed });
    else if (exit === 137) add("killed", true, { key: "exit", value: exit }, { key: "notKilled" });
    else if (exit === 143) add("asked", true, { key: "exit", value: exit });
    else if (exit) add("crashed", true, { key: "exit", value: exit });
    else if (killed) add("memory", false, { key: "killed", value: killed }, value("mem"));
    // Full, or nearly so after a steep rise and a restart: the last minutes were never reported.
    else if (odd("mem") || boot && kind === "lost" && grew >= 20 && (last.mem ?? 0) >= 90 && usual.mem !== undefined) add("memory", false, value("mem"), grew >= 10 && { key: "grew", value: grew }, boot && kind === "lost" && { key: "boot" });
    if (odd("disk")) add("disk", false, value("disk"));
    if (kind === "failed" && reason?.name === "timeout" && odd("cpu")) add("cpu", false, value("cpu"), { key: "timeout" });
    if (!list.length && kind === "lost" && together >= 3) add("shared", false, { key: "together", value: together });
    if (!list.length && kind === "lost" && boot) add("reboot", false, { key: "noWord" });
  }
  return list.sort((a, b) => Number(b.sure) - Number(a.sure));
}
