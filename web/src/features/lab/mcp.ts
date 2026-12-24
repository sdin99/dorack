import { customOf, nameKey, type CustomSoftware } from "../../../../api/src/lib/custom-software";
import type { McpReading, McpServer } from "../../../../api/src/lib/mcp-servers";
import { program, softwareIds } from "./node-detail-schema";

// What people choose in place of a program's id. Each registration gets its own.
export const MCP = "mcp";
export const transportNames: Record<McpServer["transport"], string> = { http: "Streamable HTTP", sse: "SSE", stdio: "stdio" };

type Check = { type?: string; url?: string };
type Read = { mcp?: McpReading };
type Meta = { probe?: Check; softwareProbes?: Record<string, Check>; softwareSettings?: Record<string, { endpoint?: Check }>;
  observed?: Read & { software?: Record<string, Read> } };

// One MCP server of a node, or the one its own check asks ("infra"). What the
// server says goes before what somebody typed.
export function mcpInfo(node: { meta?: object }, id: string) {
  const meta = (node.meta ?? {}) as Meta;
  const infra = id === "infra";
  const set = infra ? undefined : customOf(node.meta as Record<string, unknown>, id)?.mcp;
  const check = infra ? meta.probe : meta.softwareProbes?.[id];
  if (!set && check?.type !== "mcp") return;
  const read = (infra ? meta.observed : meta.observed?.software?.[id])?.mcp;
  return { ...set, read, url: (check ?? meta.softwareSettings?.[id]?.endpoint)?.url,
    transport: read?.transport ?? set?.transport, tools: read?.tools ?? set?.tools };
}

// A node can run several, and their names tell them apart.
export function newMcp(name: string, node?: Parameters<typeof program>[0]): CustomSoftware {
  const taken = new Set(softwareIds(node).map(id => nameKey(program(node, id)?.name ?? id)));
  let free = name;
  for (let n = 2; taken.has(nameKey(free)); n++) free = name + " " + n;
  return { name: free, version: "", icon: "plug", mcp: { transport: "http" } };
}
