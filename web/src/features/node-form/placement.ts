import { canonicalType } from "../lab/node-detail-schema";

// What usually sits below each type, the likeliest first. Only a suggestion:
// every type can still be picked anywhere.
const TOP = ["host", "router", "k8s_cluster", "external_service"];
const BELOW: Record<string, string[]> = {
  host: ["vm", "container", "k8s_cluster", "share"],
  vm: ["container", "k8s_cluster", "share"],
  container: ["container", "k8s_cluster", "share"],
  k8s_cluster: ["k8s_namespace"],
  k8s_namespace: ["k8s_service", "k8s_pvc", "k8s_cronjob"],
  router: ["host", "vm"],
  external_service: ["hosted_app"],
};
export const TYPE_GROUPS = {
  servers: ["host", "vm", "container"],
  kubernetes: ["k8s_cluster", "k8s_namespace", "k8s_service", "k8s_pvc", "k8s_cronjob"],
  others: ["router", "share", "external_service", "hosted_app"],
};
const known = Object.values(TYPE_GROUPS).flat();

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
