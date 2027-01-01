// The release of dorack-agent that goes with this Dorack. The install command
// and the updates both use it. Pure, and shared with the web app.
export const AGENT_VERSION = "0.6.0";

/** Where one host stands while several are updated. */
export type UpdateState = "queued" | "sent" | "done" | "failed" | "stopped";
/** What an agent says of the last version it was asked for. */
export const UPDATE_RESULTS = ["trying", "updated", "download", "signature", "older", "failed_before", "stopped", "silent", "error"] as const;
export type UpdateResult = typeof UPDATE_RESULTS[number];
export interface UpdateFacts {
  // "http" when it is allowed there, but others could forge a request.
  state: "on" | "off" | "http";
  // The last one that was asked for, and what came of it.
  version?: string;
  result?: UpdateResult;
}

/** A newer Dorack that was found (notify/version.ts). */
export interface AppRelease {
  version: string;
  publishedAt: string;
  /** Of its image, for those who write it into a file. */
  digest?: string;
  /** An agent may install it. It still looks at the signature itself. */
  signed?: true;
}

/** What an agent says of an update of the Dorack on its host. After "stopped" the version from before runs again, after "lost" neither. */
export const DORACK_RESULTS = ["trying", "updated", "download", "signature", "older", "failed_before", "stopped", "changed", "disk", "postgres", "lost", "error"] as const;
export type DorackResult = typeof DORACK_RESULTS[number];
export interface DorackFacts {
  state: UpdateFacts["state"];
  // Which one: the number that PostgreSQL gave its data.
  id?: string;
  version?: string;
  result?: DorackResult;
  /** Of four: get it, back up, start it, see that it works. */
  step?: number;
}
/** The last update from the page (agents/dorack.ts). */
export interface DorackUpdate {
  agentId: string;
  from: string;
  to: string;
  by: string;
  at: string;
  state: "sent" | "done" | "failed";
  reason?: Exclude<DorackResult, "trying" | "updated"> | "no_answer";
  /** The agent has begun with it. */
  tried?: true;
}

/** How Dorack was installed. "windows" and "mac" are Docker Desktop. */
export type Installation = "compose" | "windows" | "mac" | "portainer" | "kubernetes";
/** On Kubernetes, whether an update backs up first (lib/update-backup.ts). "unable" when it is set up, but would stop there. */
export type UpdateBackup = "off" | "on" | "unable";

const numbers = (version: unknown) => typeof version === "string" && /^\d{1,5}(\.\d{1,5}){2}$/.test(version) ? version.split(".").map(Number) : null;

/** Only between plain versions. A build without one is neither older nor newer. */
export function newer(a: unknown, b: unknown) {
  const x = numbers(a), y = numbers(b);
  if (!x || !y) return false;
  const i = x.findIndex((n, i) => n !== y[i]);
  return i >= 0 && x[i] > y[i];
}

/** How a host gets this release: by a button here, or only by a command there. */
export const wayToUpdate = (agent: { version?: string; update?: Pick<UpdateFacts, "state"> }) =>
  !newer(AGENT_VERSION, agent.version) ? null : agent.update?.state === "on" ? "button" as const : "command" as const;
