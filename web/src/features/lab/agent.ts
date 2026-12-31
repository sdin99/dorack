import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/lib/auth/AuthProvider";
import { createAgentCode, disconnectAgent, fetchNodeAgent, type AgentView } from "@/lib/data-source/api";
import { CODE_MINUTES } from "../../../../api/src/agents/command";
import { isAgentProbe } from "../../../../api/src/agents/policy";
import { AGENT_VERSION } from "../../../../api/src/agents/release";
import type { SoftwareNode } from "./software-settings";

export { agentAddress, agentCommand, installCommand, removeCommand, updateCommand, type Allowed } from "../../../../api/src/agents/command";

export const CODE_LASTS_MS = CODE_MINUTES * 60_000;
export const NOTES = "https://github.com/sdin99/dorack/releases/tag/agent-v" + AGENT_VERSION;

export const agentKey = (uid: string) => ["agent", uid];
export const heard = (agent: AgentView) => ["ok", "late", "duplicate"].includes(agent.state);

export const isWindows = (os: unknown) => typeof os === "string" && /^(microsoft )?windows\b/i.test(os.trim());

// The stored reading is up to a minute old. While a node is open, show what
// its agent last said.
export function useLiveNode<T extends SoftwareNode | undefined>(node: T): T {
  const { data } = useQuery({
    queryKey: agentKey(node?.uid ?? ""), queryFn: () => fetchNodeAgent(node!.uid),
    enabled: !!node && isAgentProbe(node.meta.probe), refetchInterval: 5000,
  });
  const agent = data?.agent;
  return useMemo(() => {
    if (!node || !isAgentProbe(node.meta.probe) || !agent || !heard(agent)) return node;
    const { health, ...observed } = node.meta.observed ?? {};
    return { ...node, meta: { ...node.meta, observed: { ...observed, ...agent.observed,
      // The server decides when a status changes. Only its age is newer here.
      health: health && health.status === agent.status && agent.lastSeenAt
        ? { ...health, lastCheckedAt: agent.lastSeenAt } : health } } };
  }, [node, agent]);
}

type Code = { code: string; expiresAt: string; at: number; replaces?: string };

// Shown once and kept only while this window is open.
export function useAgentSetup(uid: string, on: boolean) {
  const client = useQueryClient();
  const { isAdmin } = useAuth();
  const queryKey = agentKey(uid);
  const query = useQuery({ queryKey, queryFn: () => fetchNodeAgent(uid), enabled: on, refetchInterval: 3000 });
  const [made, setMade] = useState<Code | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const agent = query.data?.agent ?? null;
  const enrollment = query.data?.enrollment ?? null;
  const code = made && (!agent || agent.id === made.replaces) ? made : null;
  // The server's clock decides. A code that is gone well before its time was
  // used, and the new agent shows up with the next answer.
  const state = !code ? (enrollment && !agent ? "elsewhere" as const : "none" as const)
    : enrollment ? (enrollment.expiresAt === code.expiresAt ? "waiting" as const : "replaced" as const)
    : Date.now() - code.at >= CODE_LASTS_MS - 5000 ? "expired" as const : "waiting" as const;

  async function attempt(run: () => Promise<void>) {
    if (busy || !isAdmin) return;
    setBusy(true);
    setFailed(false);
    try { await run(); } catch { setFailed(true); } finally { setBusy(false); }
  }
  async function create() {
    // An answer already on its way would not know about the new code.
    await client.cancelQueries({ queryKey });
    const next = await createAgentCode(uid);
    const old = client.getQueryData<Awaited<ReturnType<typeof fetchNodeAgent>>>(queryKey)?.agent ?? null;
    client.setQueryData(queryKey, { agent: old, enrollment: { expiresAt: next.expiresAt } });
    setMade({ ...next, at: Date.now(), replaces: old?.id });
  }
  return {
    agent, code, state, busy, failed, loading: on && query.isPending, unreachable: query.isError,
    renew: () => attempt(create),
    // Choosing the method is enough to get a command, unless one is out already.
    begin: () => attempt(async () => {
      const now = await client.fetchQuery({ queryKey, queryFn: () => fetchNodeAgent(uid), staleTime: 0 });
      if (!now.agent && !now.enrollment) await create();
    }),
    stopReplacing: () => setMade(null),
    disconnect: async () => {
      if (agent) await disconnectAgent(agent.id);
      await Promise.all([queryKey, ["agents"]].map(key => client.invalidateQueries({ queryKey: key })));
    },
  };
}
export type AgentSetup = ReturnType<typeof useAgentSetup>;
