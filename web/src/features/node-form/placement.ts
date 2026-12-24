import { MCP } from "../lab/mcp";
import { canonicalType } from "../lab/node-detail-schema";

// What usually sits below each type, the likeliest first. Only a suggestion:
// every type can still be picked anywhere.
const TOP = ["host", "router", "k8s_cluster", "external_service"];
const BELOW: Record<string, string[]> = {
  host: ["vm", "container", "k8s_cluster", "share", MCP],
  vm: ["container", "k8s_cluster", "share", MCP],
  container: ["container", "k8s_cluster", "share", MCP],
  k8s_cluster: ["k8s_namespace"],
  k8s_namespace: ["k8s_service", "k8s_database", "k8s_cronjob", "k8s_pvc"],
  router: ["host", "vm"],
  external_service: ["hosted_app"],
};
export const TYPE_GROUPS = {
  servers: ["host", "vm", "container"],
  kubernetes: ["k8s_cluster", "k8s_namespace", "k8s_service", "k8s_database", "k8s_cronjob", "k8s_pvc"],
  others: ["router", "share", "external_service", "hosted_app"],
  ai: [MCP],
};
const known = Object.values(TYPE_GROUPS).flat();

// An MCP server is no type of its own: it runs in one of these.
export const mcpRuntimes = (parent?: Placed | null) =>
  canonicalType(parent?.type)?.startsWith("k8s_") ? ["k8s_service"] : ["container", "hosted_app"];

type Placed = { id: string; type: string; parentId?: string | null };

// Something that rarely has children suggests what sits beside it.
export function suggestedTypes(parent?: Placed | null) {
  const type = canonicalType(parent?.type) ?? "";
  return BELOW[type] ?? Object.values(BELOW).find(types => types.includes(type)) ?? TOP;
}

// Where a new node goes while this one is selected: below it, or beside it
// when its type rarely has children.
export function placeFor(selected?: Placed | null): string | null {
  if (!selected) return null;
  const type = canonicalType(selected.type) ?? "";
  return known.includes(type) && !BELOW[type] ? selected.parentId ?? null : selected.id;
}
