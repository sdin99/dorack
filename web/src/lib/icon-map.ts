import { mcpNode } from "../../../api/src/lib/custom-software";

// Single source of truth for choosing which NodeIcon kind and short badge
// label to render for a given node. The topology graph, sidebar tree, search
// modal, breadcrumbs, and detail panel all read from here so node visuals and
// custom icon overrides never drift apart.

export const ALL_ICON_KINDS = [
  "router",
  "host",
  "vm",
  "ct",
  "cluster",
  "ns",
  "tier",
  "svc",
  "pvc",
  "share",
  "cron",
  "ext",
  "app",
  "mcp",
  "db",
] as const;
export type IconKind = (typeof ALL_ICON_KINDS)[number];

// Canonical + alias node `type` strings → an icon shape. Unknown types fall
// back to "svc" (a generic service card).
export const TYPE_TO_ICON: Record<string, IconKind> = {
  router: "router",
  host: "host",
  vm: "vm",
  container: "ct",
  ct: "ct",
  k8s_cluster: "cluster",
  k8s_namespace: "ns",
  ns: "ns",
  k8s_platform_group: "tier",
  k8s_service: "svc",
  svc: "svc",
  k8s_pvc: "pvc",
  pvc: "pvc",
  k8s_cronjob: "cron",
  k8s_database: "db",
  external_service: "ext",
  hosted_app: "app",
  share: "share",
};

// Short uppercase badge labels (<= 5 chars) rendered on topology cards,
// breadcrumbs, and child-node rows.
export const KIND_LABEL: Record<string, string> = {
  router: "NET",
  host: "HOST",
  vm: "VM",
  container: "CT",
  ct: "CT",
  k8s_cluster: "K8S",
  k8s_namespace: "NS",
  ns: "NS",
  k8s_platform_group: "TIER",
  k8s_service: "SVC",
  svc: "SVC",
  k8s_pvc: "PVC",
  pvc: "PVC",
  k8s_cronjob: "CRON",
  k8s_database: "DB",
  external_service: "EXT",
  hosted_app: "APP",
  share: "SHARE",
};

export function iconForType(type?: string): IconKind {
  if (!type) return "svc";
  return TYPE_TO_ICON[type] ?? "svc";
}

export function kindLabelForType(type?: string): string {
  if (!type) return "?";
  return KIND_LABEL[type] ?? type.toUpperCase();
}

// Use the operator's explicit icon choice if they made one, else fall
// back to the type-derived default. `meta.iconKind` is the override
// surface (stored on the node row).
export type IconNode = { type?: string; kind?: string; meta?: { iconKind?: string | null } & Record<string, unknown> | null };

export function iconForNode(node: IconNode | null | undefined): IconKind {
  if (!node) return "svc";
  const override = node.meta?.iconKind as IconKind | undefined;
  if (override && (ALL_ICON_KINDS as readonly string[]).includes(override)) return override;
  return mcpNode(node.meta) ? "mcp" : iconForType(node.type || node.kind);
}
