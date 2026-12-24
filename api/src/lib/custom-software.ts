// Pure catalog rules used by both editors and the inventory API.
import { validMcp, type McpReading, type McpServer } from "./mcp-servers.js";

export const customIcons = ["code", "layers", "cpu", "database", "cloud", "globe"] as const;
// An MCP server always has its own icon, which nobody picks.
export type CustomSoftware = { name: string; version: string; icon: typeof customIcons[number] | "plug"; mcp?: McpServer };
export const customId = (id: string) => /^custom-[a-f0-9]{32}$/.test(id);
export const customAllowed = (type: string) =>
  ["host", "vm", "container", "ct", "k8s_service", "svc", "hosted_app"].includes(type);

export function validCustom(value: unknown): value is CustomSoftware {
  const c = value as CustomSoftware;
  return !!c && typeof c.name === "string" && c.name.length > 0 && c.name.length <= 80 &&
    c.name === c.name.trim() && typeof c.version === "string" && c.version.length <= 64 &&
    !/[\u0000-\u001f\u007f]/.test(c.name + c.version) &&
    (c.mcp === undefined ? (customIcons as readonly string[]).includes(c.icon) : c.icon === "plug" && validMcp(c.mcp)) &&
    Object.keys(c).every(key => ["name", "version", "icon", "mcp"].includes(key));
}

export function customOf(meta: Record<string, unknown> | undefined, id: string) {
  if (!customId(id)) return;
  const profiles = meta?.softwareSettings as Record<string, { custom?: unknown }> | undefined;
  const value = profiles?.[id]?.custom;
  return validCustom(value) ? value : undefined;
}

// A node that stands for one MCP server: that is all it runs, or what its own
// check asks. The map shows such a node as a server and not as its box.
export function mcpNode(meta: Record<string, unknown> | null | undefined): { tools?: number } | undefined {
  type Read = { mcp?: McpReading };
  const observed = meta?.observed as Read & { software?: Record<string, Read> } | undefined;
  const ids = [meta?.software ?? []].flat() as string[];
  if (!ids.length) return (meta?.probe as { type?: string } | undefined)?.type === "mcp" ? { tools: observed?.mcp?.tools } : undefined;
  const mcp = ids.length === 1 ? customOf(meta!, ids[0])?.mcp : undefined;
  return mcp && { tools: observed?.software?.[ids[0]]?.mcp?.tools ?? mcp.tools };
}

// Most preset IDs already match their display names after normalization.
const labels = new Map([
  ["proxmox-ve", "Proxmox VE"], ["adguard", "AdGuard Home"], ["cnpg", "CloudNativePG"],
  ["claude-rc", "Claude runtime"], ["argocd", "Argo CD"], ["homeassistant", "Home Assistant"],
  ["llamacpp", "llama.cpp"], ["openwebui", "Open WebUI"],
]);
export const nameKey = (name: string) => name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
export function softwareLabel(meta: Record<string, unknown>, id: string) {
  return customOf(meta, id)?.name ?? labels.get(id) ?? id;
}
