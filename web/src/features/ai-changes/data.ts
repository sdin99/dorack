import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth/AuthProvider";
import type { Edit, Kind, NewNode } from "../../../../api/src/ai-nodes/rules";

/** One node that an AI asked about. `ends` counts the connections and API keys that stop with it. */
export interface AiChange {
  id: string; connection: string; app: string; request: string; position: number; kind: Kind; state: "pending" | "waiting"; byPerson: boolean;
  uid: string | null; name: string; change: Partial<NewNode> & Edit & { os?: string }; before: Edit | null; ends?: number; at: string;
}
/** Something it did without anybody. */
export interface AiNews { id: string; connection: string; app: string; kind: Kind; at: string; names: string[] }
export type AiRequest = { key: string; type: "create" | "change" | "install"; app: string; at: number; items: AiChange[] };
export type Decision = { apply?: { id: string; set?: { name: string; type: string; ip: string; parent?: string | null } }[]; reject?: string[]; agents?: boolean };

// Only a page of this app may ask, and only with a session.
async function ask<T>(path: string, body?: object): Promise<T> {
  const res = await fetch("/api/ai/" + path, { method: body ? "POST" : "GET", cache: "no-store", credentials: "same-origin", redirect: "error",
    headers: { "X-Dorack-UI": "ai", ...(body && { "Content-Type": "application/json" }) }, body: body && JSON.stringify(body) });
  if (!res.ok) throw new Error(res.status === 409 ? "changed" : "error");
  return res.json();
}
export const aiChangesKey = ["ai-changes"];
export const useAiChanges = () => useQuery({ queryKey: aiChangesKey, queryFn: () => ask<{ open: AiChange[]; news: AiNews[] }>("changes"), refetchInterval: 60_000, retry: false, enabled: useAuth().isAdmin });
export const decide = (decision: Decision) => ask("decide", decision);

/** What waits for a person: new nodes and changes by connection, and the agents to install. One that an AI installs itself is not in here. */
export function aiRequests(open: AiChange[] = []): AiRequest[] {
  const all = new Map<string, AiRequest>();
  for (const item of open) {
    if (item.state !== "pending") continue;
    const type = item.kind === "create" ? "create" : item.kind === "install" ? "install" : "change", key = type === "install" ? type : type + item.connection, at = Date.parse(item.at);
    const there = all.get(key);
    if (there) { there.items.push(item); there.at = Math.max(there.at, at); } else all.set(key, { key, type, app: item.app, at, items: [item] });
  }
  return [...all.values()].sort((a, b) => b.at - a.at);
}
