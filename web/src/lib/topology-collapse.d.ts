export type CollapseOverrides = Record<string, boolean>;

export interface ParentRollup {
  hasChildren: boolean;
  isCollapsed: boolean;
  directCount: number;
  totalDescendants: number;
  hiddenCount: number;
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
  nodeWidth?: number;
  nodeHeight?: number;
}): ExpandedNamespaceBox[];
