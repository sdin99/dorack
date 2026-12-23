export type CollapseOverrides = Record<string, boolean>;

export const PLATFORM_GROUP_PREFIX: string;

export interface ParentRollup {
  hasChildren: boolean;
  isCollapsed: boolean;
  directCount: number;
  totalDescendants: number;
  hiddenCount: number;
  badgeCount: number;
  errCount: number;
  warnCount: number;
  issueCount: number;
  worstStatus: "err" | "warn" | null;
}

export interface ProxiedEdge {
  id: string;
  dbId: string | null;
  sourceId: string;
  targetId: string;
  type: string;
  isProxied: boolean;
  count: number;
  label: string;
  underlyingNodeIds: string[];
}

export interface VisibleTopologyResult {
  childrenByParent: Map<string, string[]>;
  collapsedSet: Set<string>;
  visibleIds: Set<string>;
  rollupByParent: Map<string, ParentRollup>;
  proxiedEdges: ProxiedEdge[];
  visibleRepresentative: (id: string) => string | null;
}

export interface ExpandedNamespaceBox {
  parentId: string;
  label: string;
  kindLabel: "TIER" | "NS";
  isTierGroup: boolean;
  count: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AnchoredPositionsResult {
  positions: Map<string, { x: number; y: number }>;
  offset: { x: number; y: number };
}

export interface PlatformTierMapResult {
  mapNodes: Record<string, any>;
  virtualGroupIds: Set<string>;
}

export function isVirtualPlatformGroupId(id: string | null | undefined): boolean;
export function clusterIdFromVirtualPlatformGroupId(id: string | null | undefined): string | null;
export function isVirtualPlatformGroup(node: any): boolean;
export function isNamespaceNode(node: any): boolean;
export function namespaceLabel(node: any): string;
export function manualNamespaceTier(node: any): "platform" | "workload" | null;
export function effectiveNamespaceTier(node: any): "platform" | "workload" | "unclassified" | null;
export function descendantRows(nodes: Record<string, any>, rootId: string, platformOnly?: boolean): any[];
export function subtreeState(node: any): string | null;
export function nextManualTierForToggle(node: any): "platform" | "workload" | null;
export function synthesizePlatformTierMap(
  rawNodesMap: Record<string, any>,
  groupLabel?: string,
): PlatformTierMapResult;

export function isDefaultMapCollapsed(node: any): boolean;
export function isNodeMapCollapsed(
  node: any,
  hasChildren: boolean,
  overrides?: CollapseOverrides | null,
): boolean;
export function revealAncestorsWithAnchor(
  nodesMap: Record<string, any>,
  targetId: string | null | undefined,
  overrides?: CollapseOverrides | null,
): { nextOverrides: CollapseOverrides; anchorId: string | null } | null;
export function revealAncestorsOverrides(
  nodesMap: Record<string, any>,
  targetId: string | null | undefined,
  overrides?: CollapseOverrides | null,
): CollapseOverrides | null;
export function computeAnchoredPositions(
  rawDagrePos: Map<string, { x: number; y: number }>,
  prevPositions: Map<string, { x: number; y: number }> | null | undefined,
  anchorId: string | null | undefined,
  fallbackOffset?: { x: number; y: number },
): AnchoredPositionsResult;
export function computeVisibleTopology(
  nodesMap: Record<string, any>,
  rawEdges: any[] | undefined,
  overrides?: CollapseOverrides | null,
): VisibleTopologyResult;
export function computeExpandedNamespaceBoxes(args: {
  NODES: Record<string, any>;
  visibleIds: Set<string>;
  collapsedSet?: Set<string>;
  positions: Map<string, { x: number; y: number }>;
  controlSpace?: (id: string) => number;
  nodeWidth?: number;
  nodeHeight?: number;
}): ExpandedNamespaceBox[];
