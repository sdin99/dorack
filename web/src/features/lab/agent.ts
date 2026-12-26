import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createAgentCode, disconnectAgent, fetchNodeAgent, type AgentView } from "@/lib/data-source/api";
import { isAgentProbe } from "../../../../api/src/agents/policy";
import { AGENT_VERSION } from "../../../../api/src/agents/release";
import type { SoftwareNode } from "./software-settings";

export const CODE_LASTS_MS = 15 * 60_000;
const RELEASE = `https://github.com/sdin99/dorack/releases/download/agent-v${AGENT_VERSION}/`;
export const NOTES = "https://github.com/sdin99/dorack/releases/tag/agent-v" + AGENT_VERSION;

export const agentKey = (uid: string) => ["agent", uid];
export const heard = (agent: AgentView) => ["ok", "late", "duplicate"].includes(agent.state);

// The address goes into a command that runs as root or administrator, so only a plain host and
// port get through.
export function agentAddress(value: string) {
  try {
    const url = new URL(value.trim());
    const ok = /^https?:$/.test(url.protocol) && !url.username && !url.password && !url.search && !url.hash &&
      url.pathname === "/" && /^([a-z0-9._-]+|\[[0-9a-f:.]+\])$/i.test(url.hostname);
    return ok ? { url: url.origin, plain: url.protocol === "http:",
      local: /^(localhost|.*\.localhost|127(\.\d+){3}|\[::1\])$/.test(url.hostname) } : null;
  } catch { return null; }
}

export const isWindows = (os: unknown) => typeof os === "string" && /^(microsoft )?windows\b/i.test(os.trim());

// PowerShell cannot pass options to a script it reads from a pipe.
const windowsScript = `& ([scriptblock]::Create((irm ${RELEASE}install.ps1)))`;
const linuxScript = `curl -fsSL ${RELEASE}install.sh | sudo sh`;
/** What is allowed there. Dorack can neither turn these on nor off. */
export interface Allowed { docker?: boolean; processes?: boolean; updates?: boolean }
const options = (windows: boolean, { docker, processes, updates }: Allowed) => (windows
  ? [processes && "-Processes", updates && "-Updates"]
  : [docker && "--docker", processes && "--processes", updates && "--updates"]).filter(Boolean).map(option => " " + option).join("");
export const installCommand = (windows: boolean, url: string, code: string, allowed: Allowed) => (windows
  ? `${windowsScript} -Url '${url}' -Code ${code}` : `${linuxScript} -s -- --url '${url}' --code ${code}`) + options(windows, allowed);
/** Without an address and a code the connection stays as it is. */
export function updateCommand(windows: boolean, allowed: Allowed) {
  const chosen = options(windows, allowed);
  return windows ? windowsScript + chosen : linuxScript + (chosen && " -s --" + chosen);
}
/** Something of the installed agent itself, such as "updates on". */
export const agentCommand = (windows: boolean, words: string) =>
  (windows ? '& "$env:ProgramFiles\\dorack-agent\\dorack-agent.exe" ' : "sudo dorack-agent ") + words;
export const removeCommand = (windows: boolean) =>
  windows ? windowsScript + " -Uninstall" : "sudo dorack-agent uninstall";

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
    if (busy) return;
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
