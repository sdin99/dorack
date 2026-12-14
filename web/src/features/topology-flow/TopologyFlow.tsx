// Phase 3A.2 — design's icon-card silhouette inside React Flow.
// Phase 3B: drag-to-reparent (drop on a node = child of it).
// Phase 3C: dagre keeps the layout automatic, BUT the layout only
// recomputes when the graph *structure* changes (nodes added/removed/
// reparented) — never on a plain name/icon/status edit. That kills the
// "cards jump around when I rename something" feeling while still
// auto-tidying the tree. Positions are not user-owned; a drag is purely
// a reparent gesture and the node snaps back into the dagre layout.
// @ts-nocheck — Phase 3 POC.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  MarkerType,
  applyNodeChanges,
  useReactFlow,
  useViewport,
  type Node as RFNode,
  type Edge as RFEdge,
  type NodeChange,
  type Connection,
} from "@xyflow/react";
import dagre from "@dagrejs/dagre";
import "@xyflow/react/dist/style.css";
import { useSorack } from "@/lib/data-source/SorackData";
import { siblingSort, appendToSiblings } from "@/lib/sort";
import { useIsDesktop } from "@/lib/use-is-desktop";
import { iconForNode, kindLabelForType } from "@/lib/icon-map";
import {
  computeAnchoredPositions,
  computeExpandedNamespaceBoxes,
  computeVisibleTopology,
  isNodeMapCollapsed,
  isVirtualPlatformGroupId,
  revealAncestorsWithAnchor,
  synthesizePlatformTierMap,
  type CollapseOverrides,
  type ExpandedNamespaceBox,
} from "@/lib/topology-collapse";
import { SorackNode } from "./SorackNode";
import { SorackEdge } from "./SorackEdge";
import { softwareIds } from "@/features/lab/node-detail-schema";

const NODE_W = 200;
const NODE_H = 64;
// Software badges share the kind row inside SorackNode (logos sit next to the
// KIND label), so every node has the same layout height. Uniform height = same
// rank center y in dagre = straight parent→child edges, regardless of whether
// either end runs software.
const nodeHeight = (_node: any): number => NODE_H;

const nodeTypes = { sorack: SorackNode };
const edgeTypes = { sorack: SorackEdge };

// Phase 3D + H2 edge typing. `contains` stays implicit (derived from
// node.parentId) — DB rows of any other type are explicit relationships.
// `runs_on` models many-to-many cluster/workload hosting across multiple
// physical hosts or VMs without forcing a single-parent tree distortion.
const EDGE_STYLES: Record<string, { stroke: string; strokeDasharray?: string; strokeWidth: number }> = {
  contains: { stroke: "var(--border-strong)", strokeWidth: 1.5 },
  depends:  { stroke: "var(--accent)",        strokeWidth: 1.5, strokeDasharray: "6 4" },
  mounts:   { stroke: "var(--ok)",            strokeWidth: 1.5, strokeDasharray: "2 4" },
  routes:   { stroke: "var(--warn)",          strokeWidth: 1.5, strokeDasharray: "8 3 2 3" },
  runs_on:  { stroke: "var(--runs-on)",       strokeWidth: 1.5, strokeDasharray: "4 3" },
};
function styleForEdgeType(type: string) {
  return EDGE_STYLES[type] ?? { stroke: "var(--fg-3)", strokeWidth: 1.5, strokeDasharray: "4 4" };
}

// Pure dagre layout — returns top-left positions keyed by id.
function dagrePositions(
  ids: string[],
  edges: { source: string; target: string }[],
  heightOf: (id: string) => number,
): Map<string, { x: number; y: number }> {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: "LR", nodesep: 36, ranksep: 96, marginx: 24, marginy: 24 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const id of ids) g.setNode(id, { width: NODE_W, height: heightOf(id) });
  for (const e of edges) g.setEdge(e.source, e.target);
  dagre.layout(g);
  const out = new Map<string, { x: number; y: number }>();
  for (const id of ids) {
    const p = g.node(id);
    out.set(id, { x: p.x - NODE_W / 2, y: p.y - heightOf(id) / 2 });
  }
  return out;
}

function isInSubtree(descendantId: string, ancestorId: string, NODES: Record<string, any>): boolean {
  let cur = NODES[descendantId];
  while (cur) {
    if (cur.id === ancestorId) return true;
    cur = cur.parentId ? NODES[cur.parentId] : null;
  }
  return false;
}

function collectDescendants(rootId: string, NODES: Record<string, any>): string[] {
  const out: string[] = [];
  const stack = [rootId];
  while (stack.length) {
    const id = stack.pop()!;
    for (const n of Object.values(NODES) as any[]) {
      if (n.parentId === id) { out.push(n.id); stack.push(n.id); }
    }
  }
  return out;
}

interface Props {
  selectedId?: string | null;
  onSelect?: (id: string | null) => void;
  onNodeContextMenu?: (e: React.MouseEvent, nodeId: string) => void;
  onPaneContextMenu?: (e: React.MouseEvent) => void;
  onConnect?: (conn: { source: string; target: string }, position: { x: number; y: number }) => void;
  onEdgeContextMenu?: (e: React.MouseEvent, edge: { id: string; sourceId: string; targetId: string; type: string }) => void;
  isDimmed?: (id: string) => boolean;
  selectedIds?: Set<string>;
  onSelectedIdsChange?: (next: Set<string>) => void;
  onUndo?: () => void;
  onRedo?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  undoIcon?: React.ReactNode;
  redoIcon?: React.ReactNode;
  onCreateFirstNode?: () => void;
}

// ─── Rubber-band selection ────────────────────────────────────────
function RubberBand({
  onSelect,
  suppressClickRef,
}: {
  onSelect: (added: Set<string>) => void;
  suppressClickRef: React.MutableRefObject<boolean>;
}) {
  const rf = useReactFlow();
  const [rect, setRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!(e.metaKey || e.ctrlKey)) {
        suppressClickRef.current = false;
        return;
      }
      const target = e.target as HTMLElement | null;
      if (!target || !target.closest('.react-flow__pane')) {
        suppressClickRef.current = false;
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      startRef.current = { x: e.clientX, y: e.clientY };
      setRect({ x: e.clientX, y: e.clientY, w: 0, h: 0 });
      suppressClickRef.current = true;
    };
    const onMove = (e: MouseEvent) => {
      if (!startRef.current) return;
      const sx = Math.min(e.clientX, startRef.current.x);
      const sy = Math.min(e.clientY, startRef.current.y);
      const w = Math.abs(e.clientX - startRef.current.x);
      const h = Math.abs(e.clientY - startRef.current.y);
      setRect({ x: sx, y: sy, w, h });
    };
    const onUp = (e: MouseEvent) => {
      if (!startRef.current) return;
      const start = startRef.current;
      startRef.current = null;
      setRect(null);
      const dx = Math.abs(e.clientX - start.x);
      const dy = Math.abs(e.clientY - start.y);
      if (dx < 3 && dy < 3) return;
      const sx1 = Math.min(start.x, e.clientX);
      const sy1 = Math.min(start.y, e.clientY);
      const sx2 = Math.max(start.x, e.clientX);
      const sy2 = Math.max(start.y, e.clientY);
      const tl = rf.screenToFlowPosition({ x: sx1, y: sy1 });
      const br = rf.screenToFlowPosition({ x: sx2, y: sy2 });
      const added = new Set<string>();
      for (const n of rf.getNodes()) {
        if (isVirtualPlatformGroupId(n.id)) continue;
        const nx = n.position.x;
        const ny = n.position.y;
        const nw = (n as any).width ?? n.measured?.width ?? 200;
        const nh = (n as any).height ?? n.measured?.height ?? 64;
        if (nx + nw >= tl.x && nx <= br.x && ny + nh >= tl.y && ny <= br.y) {
          added.add(n.id);
        }
      }
      if (added.size > 0) onSelect(added);
    };
    document.addEventListener('mousedown', onDown, true);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [rf, onSelect, suppressClickRef]);

  if (!rect) return null;
  return createPortal(
    <div
      className="rubber-band"
      style={{
        position: 'fixed',
        left: rect.x, top: rect.y,
        width: rect.w, height: rect.h,
        pointerEvents: 'none',
      }}
    />,
    document.body,
  );
}

const MAP_COLLAPSE_LS_KEY = "sorack-map-collapse-v1";

function loadCollapseOverrides(): CollapseOverrides {
  try {
    const raw = localStorage.getItem(MAP_COLLAPSE_LS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function NamespaceGroupBackdrop({
  boxes,
  selectedId,
}: {
  boxes: ExpandedNamespaceBox[];
  selectedId?: string | null;
}) {
  const { x, y, zoom } = useViewport();
  if (!boxes || boxes.length === 0) return null;
  return (
    <div
      className="sorack-ns-backdrop-layer"
      style={{ transform: `translate(${x}px, ${y}px) scale(${zoom})` }}
      aria-hidden="true"
    >
      {boxes.map((b) => (
        <div
          key={b.parentId}
          className={
            `sorack-ns-group-box` +
            `${b.isTierGroup ? " is-tier-group" : ""}` +
            `${selectedId === b.parentId ? " is-focused" : ""}`
          }
          style={{ left: b.x, top: b.y, width: b.width, height: b.height }}
        >
          <span className="sorack-ns-group-label">
            {b.kindLabel ?? kindLabelForType("k8s_namespace")} · {b.label}
          </span>
        </div>
      ))}
    </div>
  );
}

export function TopologyFlow({ selectedId = null, onSelect, onNodeContextMenu, onPaneContextMenu, onConnect, onEdgeContextMenu, isDimmed, selectedIds, onSelectedIdsChange, onUndo, onRedo, canUndo, canRedo, undoIcon, redoIcon, onCreateFirstNode }: Props = {}) {
  const { t } = useTranslation();
  const { NODES, EDGES, loading, updateNode, bulkUpdate } = useSorack();
  const isDesktop = useIsDesktop();
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [focusedVirtualId, setFocusedVirtualId] = useState<string | null>(null);
  const suppressPaneClickRef = useRef<boolean>(false);

  // H1b + H2: Map-only subtree collapse + virtual Platform namespace grouping
  const [collapseOverrides, setCollapseOverrides] = useState<CollapseOverrides>(() =>
    loadCollapseOverrides(),
  );
  const prevPosMapRef = useRef<Map<string, { x: number; y: number }>>(new Map());
  const pendingAnchorRef = useRef<string | null>(null);
  const layoutOffsetRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  const platformGroupLabel = t("map.platformGroupName", { defaultValue: "Platform" });
  const { mapNodes } = useMemo(
    () => synthesizePlatformTierMap(NODES, platformGroupLabel),
    [NODES, platformGroupLabel],
  );

  useEffect(() => {
    try {
      localStorage.setItem(MAP_COLLAPSE_LS_KEY, JSON.stringify(collapseOverrides));
    } catch {}
  }, [collapseOverrides]);

  useEffect(() => {
    if (selectedId) setFocusedVirtualId(null);
  }, [selectedId]);

  useEffect(() => {
    if (!selectedId) return;
    setCollapseOverrides((prev) => {
      const res = revealAncestorsWithAnchor(mapNodes, selectedId, prev);
      if (!res) return prev;
      if (res.anchorId) pendingAnchorRef.current = res.anchorId;
      return res.nextOverrides;
    });
  }, [selectedId, mapNodes]);

  const visTopo = useMemo(
    () => computeVisibleTopology(mapNodes, EDGES, collapseOverrides),
    [mapNodes, EDGES, collapseOverrides],
  );

  const toggleNodeCollapse = useCallback(
    (nodeId: string) => {
      const node = mapNodes[nodeId];
      if (!node) return;
      const hasKids = (visTopo.childrenByParent.get(nodeId)?.length ?? 0) > 0;
      if (!hasKids) return;
      pendingAnchorRef.current = nodeId;
      setCollapseOverrides((prev) => {
        const cur = isNodeMapCollapsed(node, true, prev);
        return { ...prev, [nodeId]: !cur };
      });
    },
    [mapNodes, visTopo.childrenByParent],
  );

  // Layout signature — ONLY the visible structure + collapsed flags affect
  // dagre positions, so name / icon / status edits never reshuffle cards.
  const layoutKey = useMemo(() => {
    return (Object.values(mapNodes) as any[])
      .filter((n) => visTopo.visibleIds.has(n.id))
      .map(
        (n) =>
          `${n.id}:${n.parentId ?? ""}:${n.meta?.orderIdx ?? ""}:${visTopo.collapsedSet.has(n.id) ? "C" : "E"}`,
      )
      .sort()
      .join("|");
  }, [mapNodes, visTopo.visibleIds, visTopo.collapsedSet]);

  const { nodes: laidNodes, edges: treeEdges } = useMemo(() => {
    const all = (Object.values(mapNodes) as any[])
      .filter((n) => visTopo.visibleIds.has(n.id))
      .sort(siblingSort);
    if (all.length === 0) return { nodes: [] as RFNode[], edges: [] as RFEdge[] };

    const rfEdges: RFEdge[] = all
      .filter((n) => n.parentId && visTopo.visibleIds.has(n.parentId))
      .map((n) => ({
        id: `e-${n.parentId}-${n.id}`,
        source: n.parentId,
        target: n.id,
        type: "smoothstep",
        data: { sorackType: "contains", source: n.parentId, target: n.id, dbId: null },
        style: styleForEdgeType("contains"),
      }));

    const sourceIds = new Set(rfEdges.map((e) => e.source));
    const targetIds = new Set(rfEdges.map((e) => e.target));

    const rawDagrePos = dagrePositions(all.map((n) => n.id), rfEdges, (id) => nodeHeight(mapNodes[id]));
    let anchorId = pendingAnchorRef.current;
    if (!anchorId && prevPosMapRef.current.size > 0) {
      if (selectedId && prevPosMapRef.current.has(selectedId) && rawDagrePos.has(selectedId)) {
        anchorId = selectedId;
      } else {
        const stableRoot = all.find((n) => !targetIds.has(n.id) && prevPosMapRef.current.has(n.id));
        if (stableRoot) anchorId = stableRoot.id;
      }
    }
    const { positions: dagrePos, offset } = computeAnchoredPositions(
      rawDagrePos,
      prevPosMapRef.current,
      anchorId,
      layoutOffsetRef.current,
    );
    layoutOffsetRef.current = offset;
    pendingAnchorRef.current = null;

    const rfNodes: RFNode[] = all.map((n) => {
      const hasKids = (visTopo.childrenByParent.get(n.id)?.length ?? 0) > 0;
      const isVirtual = Boolean(n.isVirtual);
      return {
        id: n.id,
        type: "sorack",
        width: NODE_W,
        height: nodeHeight(n),
        draggable: !isVirtual,
        connectable: !isVirtual,
        data: {
          name: n.name,
          kind: n.kind ?? n.type,
          status: n.status,
          monitored: n.monitored,
          isVirtual,
          isRoot: !targetIds.has(n.id),
          isLeaf: !sourceIds.has(n.id) && !hasKids,
          iconKind: iconForNode(n),
          software: isVirtual ? [] : softwareIds(n),
        },
        position: dagrePos.get(n.id) ?? { x: 0, y: 0 },
      };
    });

    return { nodes: rfNodes, edges: rfEdges };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutKey]);

  // DB edges (Phase 3D + H2) layered over the tree, with proxy re-routing for
  // hidden descendants inside collapsed namespaces or collapsed Platform tiers.
  const activeFocusId = focusedVirtualId ?? selectedId;
  const dbEdges = useMemo<RFEdge[]>(() => {
    return visTopo.proxiedEdges.map((pe) => {
      const focused =
        !!activeFocusId &&
        (pe.sourceId === activeFocusId ||
          pe.targetId === activeFocusId ||
          pe.underlyingNodeIds.includes(activeFocusId));
      const base = styleForEdgeType(pe.type);
      return {
        id: pe.id,
        source: pe.sourceId,
        target: pe.targetId,
        type: "sorack",
        animated: focused && pe.type === "depends",
        zIndex: focused ? 1000 : 0,
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 16,
          height: 16,
          color: focused ? base.stroke : "var(--fg-4)",
        },
        data: {
          sorackType: pe.type,
          dbId: pe.dbId,
          sourceId: pe.sourceId,
          targetId: pe.targetId,
          label: pe.label,
          focused,
        },
        style: {
          ...base,
          opacity: focused ? 1 : 0.28,
          strokeWidth: focused ? base.strokeWidth + 0.5 : base.strokeWidth,
        },
      };
    });
  }, [visTopo.proxiedEdges, activeFocusId]);

  const edges = useMemo(() => [...treeEdges, ...dbEdges], [treeEdges, dbEdges]);

  const hiddenParentTargets = useMemo(() => {
    if (!draggingId) return null;
    const group = selectedIds?.has(draggingId) ? selectedIds : new Set([draggingId]);
    const tops = new Set<string>();
    for (const id of group) {
      const pid = (mapNodes as any)[id]?.parentId ?? null;
      if (!pid || !group.has(pid)) tops.add(id);
    }
    return tops;
  }, [draggingId, selectedIds, mapNodes]);

  const visibleEdges = useMemo(() => {
    const base = hiddenParentTargets
      ? edges.filter((e) => !((e.data as any)?.sorackType === "contains" && hiddenParentTargets.has(e.target as string)))
      : edges;
    if (!isDimmed) return base;
    return base.map((e) => {
      const dim = isDimmed(e.source) || isDimmed(e.target);
      if (!dim) return e;
      const curStyle = (e.style as any) ?? {};
      const curOpacity = typeof curStyle.opacity === "number" ? curStyle.opacity : 1;
      return { ...e, style: { ...curStyle, opacity: Math.min(curOpacity, 0.12) } };
    });
  }, [edges, hiddenParentTargets, isDimmed]);

  const [posNodes, setPosNodes] = useState<RFNode[]>(laidNodes);
  useEffect(() => { setPosNodes(laidNodes); }, [laidNodes]);
  useEffect(() => {
    const m = new Map<string, { x: number; y: number }>();
    for (const pn of posNodes) m.set(pn.id, pn.position);
    prevPosMapRef.current = m;
  }, [posNodes]);

  const onNodesChange = useCallback(
    (changes: NodeChange[]) => setPosNodes((ns) => applyNodeChanges(changes, ns)),
    [],
  );

  const expandedBoxes = useMemo(() => {
    const posMap = new Map<string, { x: number; y: number }>();
    for (const pn of posNodes) posMap.set(pn.id, pn.position);
    return computeExpandedNamespaceBoxes({
      NODES: mapNodes,
      visibleIds: visTopo.visibleIds,
      collapsedSet: visTopo.collapsedSet,
      positions: posMap,
      nodeWidth: NODE_W,
      nodeHeight: NODE_H,
    });
  }, [mapNodes, visTopo.visibleIds, visTopo.collapsedSet, posNodes]);

  const nodes = useMemo(
    () => posNodes.map((n) => {
      const live = mapNodes[n.id];
      const isVirtual = Boolean(live?.isVirtual);
      const rollup = visTopo.rollupByParent.get(n.id);
      const isInBulkSet = !isVirtual && (selectedIds?.has(n.id) ?? false);
      const dimmed = isDimmed
        ? isVirtual
          ? (visTopo.childrenByParent.get(n.id) ?? []).every((cid) => isDimmed(cid))
          : isDimmed(n.id)
        : false;
      return {
        ...n,
        draggable: !isVirtual,
        connectable: !isVirtual,
        selected: isInBulkSet || (isVirtual ? n.id === focusedVirtualId : n.id === selectedId),
        data: {
          ...n.data,
          name: live?.name ?? n.data.name,
          status: live?.status ?? n.data.status,
          monitored: live?.monitored ?? n.data.monitored,
          isVirtual,
          kind: live?.kind ?? live?.type ?? n.data.kind,
          iconKind: live ? iconForNode(live) : n.data.iconKind,
          software: live && !isVirtual ? softwareIds(live) : [],
          tags: (live?.tags as string[] | undefined) ?? n.data.tags ?? [],
          isDropTarget: n.id === dropTargetId,
          dimmed,
          maintenance: !!live?.meta?.maintenance,
          hasChildren: !!rollup?.hasChildren,
          isCollapsed: !!rollup?.isCollapsed,
          hiddenCount: rollup?.badgeCount ?? rollup?.hiddenCount ?? 0,
          rollupIssueCount: rollup?.issueCount ?? 0,
          rollupWorstStatus: rollup?.worstStatus ?? null,
          onToggleCollapse: () => toggleNodeCollapse(n.id),
        },
      };
    }),
    [posNodes, selectedId, focusedVirtualId, dropTargetId, mapNodes, isDimmed, selectedIds, visTopo.rollupByParent, visTopo.childrenByParent, toggleNodeCollapse],
  );

  const findDropTarget = useCallback((dragged: RFNode): string | null => {
    const dL = dragged.position.x;
    const dR = dL + NODE_W;
    const dT = dragged.position.y;
    const dB = dT + NODE_H;
    const dCx = dL + NODE_W / 2;
    const dCy = dT + NODE_H / 2;
    const groupIds = selectedIds?.has(dragged.id) ? Array.from(selectedIds) : [dragged.id];
    const groupSet = new Set(groupIds);
    let best: { id: string; dist: number } | null = null;
    for (const n of posNodes) {
      if (groupSet.has(n.id) || isVirtualPlatformGroupId(n.id)) continue;
      const nL = n.position.x;
      const nR = nL + NODE_W;
      const nT = n.position.y;
      const nB = nT + NODE_H;
      const overlap = dR > nL && dL < nR && dB > nT && dT < nB;
      if (!overlap) continue;
      let cycle = false;
      for (const gid of groupIds) {
        if (isInSubtree(n.id, gid, NODES)) { cycle = true; break; }
      }
      if (cycle) continue;
      const ncx = nL + NODE_W / 2;
      const ncy = nT + NODE_H / 2;
      const dist = (ncx - dCx) ** 2 + (ncy - dCy) ** 2;
      if (!best || dist < best.dist) best = { id: n.id, dist };
    }
    return best?.id ?? null;
  }, [posNodes, NODES, selectedIds]);

  const dragRef = useRef<null | {
    draggedId: string;
    groupIds: string[];
    movedIds: string[];
    initial: Map<string, { x: number; y: number }>;
  }>(null);

  const onNodeDragStart = (_e: any, dragged: RFNode) => {
    if (isVirtualPlatformGroupId(dragged.id)) return;
    const groupIds = selectedIds?.has(dragged.id)
      ? Array.from(selectedIds).filter((id) => !isVirtualPlatformGroupId(id))
      : [dragged.id];
    const moved = new Set<string>(groupIds);
    for (const gid of groupIds) {
      for (const d of collectDescendants(gid, mapNodes)) moved.add(d);
    }
    const initial = new Map<string, { x: number; y: number }>();
    for (const id of moved) {
      const sn = id === dragged.id ? dragged : posNodes.find((n) => n.id === id);
      if (sn) initial.set(id, { ...sn.position });
    }
    dragRef.current = { draggedId: dragged.id, groupIds, movedIds: Array.from(moved), initial };
    setDraggingId(dragged.id);
  };

  const onNodeDrag = (_e: any, dragged: RFNode) => {
    if (isVirtualPlatformGroupId(dragged.id)) return;
    setDropTargetId(findDropTarget(dragged));
    const st = dragRef.current;
    if (!st) return;
    const start = st.initial.get(st.draggedId);
    if (!start) return;
    const dx = dragged.position.x - start.x;
    const dy = dragged.position.y - start.y;
    const movedSet = new Set(st.movedIds);
    setPosNodes((ns) => ns.map((n) => {
      if (n.id === st.draggedId) return n;
      if (!movedSet.has(n.id)) return n;
      const init = st.initial.get(n.id); if (!init) return n;
      return { ...n, position: { x: init.x + dx, y: init.y + dy } };
    }));
  };

  const lastPointerRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const onConnectHandler = useCallback((conn: Connection) => {
    if (!conn.source || !conn.target || conn.source === conn.target) return;
    if (isVirtualPlatformGroupId(conn.source) || isVirtualPlatformGroupId(conn.target)) return;
    onConnect?.({ source: conn.source, target: conn.target }, lastPointerRef.current);
  }, [onConnect]);

  const onEdgeContextMenuHandler = useCallback((e: React.MouseEvent, edge: RFEdge) => {
    e.preventDefault();
    const d = (edge.data || {}) as any;
    if (!d.dbId) return;
    onEdgeContextMenu?.(e, {
      id: edge.id,
      sourceId: edge.source,
      targetId: edge.target,
      type: d.sorackType ?? "depends",
    });
  }, [onEdgeContextMenu]);

  const onNodeDragStop = (_e: any, dragged: RFNode) => {
    if (isVirtualPlatformGroupId(dragged.id)) return;
    const target = findDropTarget(dragged);
    setDropTargetId(null);
    setDraggingId(null);
    const st = dragRef.current;
    dragRef.current = null;

    if (target && st) {
      const movingIds = st.groupIds.filter((id) => (NODES[id]?.parentId ?? null) !== target);
      if (movingIds.length > 0) {
        const targetSiblings = (Object.values(NODES) as any[])
          .filter((n: any) => (n.parentId ?? null) === target && !movingIds.includes(n.id));
        const { reflowItems, newOrderIdx } = appendToSiblings(targetSiblings);
        const startIdx = newOrderIdx ?? 1000;
        const items: Array<{ id: string; patch: any }> = [
          ...reflowItems,
          ...movingIds.map((id, i) => ({
            id,
            patch: { parentId: target, meta: { orderIdx: startIdx + i * 1000 } },
          })),
        ];
        if (items.length === 1) {
          updateNode(items[0].id, items[0].patch)
            .catch((err: any) => console.error("reparent failed:", items[0].id, err));
          return;
        }
        bulkUpdate(items).catch((err: any) => console.error("bulk reparent failed:", err));
        return;
      }
    }
    if (st) {
      setPosNodes((ns) => ns.map((n) => {
        const init = st.initial.get(n.id);
        return init ? { ...n, position: init } : n;
      }));
    }
  };

  if (loading && nodes.length === 0) {
    return (
      <div style={{ padding: 24, color: "var(--fg-2)", fontFamily: "var(--sans)" }}>
        loading inventory…
      </div>
    );
  }

  if (!loading && nodes.length === 0) {
    return (
      <div className="tf-empty" data-testid="map-empty">
        <div className="tf-empty-card">
          <h2>{t("map.empty.title", { defaultValue: "No nodes yet" })}</h2>
          <p>
            {t("map.empty.body", {
              defaultValue:
                "A node is anything you want to see the state of — a host, a VM, a container, a namespace, a service. Add one and attach a probe to it.",
            })}
          </p>
          {onCreateFirstNode && (
            <button className="tf-empty-cta" data-testid="map-empty-cta" onClick={onCreateFirstNode}>
              {t("map.empty.cta", { defaultValue: "Add your first node" })}
            </button>
          )}
          <p className="tf-empty-hint">
            {t("map.empty.hint", {
              defaultValue: "You can also right-click anywhere on the canvas.",
            })}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      style={{ width: "100%", height: "100%", background: "var(--bg)" }}
      onPointerMove={(e) => { lastPointerRef.current = { x: e.clientX, y: e.clientY }; }}
    >
      <ReactFlow
        nodes={nodes}
        edges={visibleEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        fitView
        fitViewOptions={{ padding: 0.2, minZoom: 0.1 }}
        minZoom={0.1}
        maxZoom={2}
        proOptions={{ hideAttribution: true }}
        deleteKeyCode={null}
        selectionKeyCode={null}
        multiSelectionKeyCode={null}
        onNodeClick={(e, node) => {
          // Consistent card interaction across real and virtual cards:
          // folding/unfolding belongs strictly to the right-edge +N / − button,
          // never to card-body clicks. Clicking the virtual Platform card
          // focuses it on the canvas (highlighting its relationship edges)
          // without pushing a non-DB ?node= route.
          if (isVirtualPlatformGroupId(node.id)) {
            setFocusedVirtualId(node.id);
            onSelect?.(null);
            onSelectedIdsChange?.(new Set());
            return;
          }
          setFocusedVirtualId(null);
          const modifier = e.metaKey || e.ctrlKey || e.shiftKey;
          if (modifier && onSelectedIdsChange) {
            const next = new Set(selectedIds ?? new Set<string>());
            if (next.has(node.id)) next.delete(node.id);
            else next.add(node.id);
            onSelectedIdsChange(next);
            return;
          }
          onSelect?.(node.id);
          onSelectedIdsChange?.(new Set([node.id]));
        }}
        onPaneClick={() => {
          if (suppressPaneClickRef.current) {
            suppressPaneClickRef.current = false;
            return;
          }
          setFocusedVirtualId(null);
          onSelect?.(null);
          onSelectedIdsChange?.(new Set());
        }}
        onNodesChange={onNodesChange}
        onNodeContextMenu={(e, node) => onNodeContextMenu?.(e, node.id)}
        onPaneContextMenu={(e) => onPaneContextMenu?.(e as any)}
        onEdgeContextMenu={onEdgeContextMenuHandler}
        onConnect={onConnectHandler}
        onNodeDragStart={onNodeDragStart}
        onNodeDrag={onNodeDrag}
        onNodeDragStop={onNodeDragStop}
        panOnDrag={true}
        nodesDraggable={true}
        zoomOnPinch={true}
      >
        <Background gap={24} size={1} color="var(--dot)" />
        <NamespaceGroupBackdrop boxes={expandedBoxes} selectedId={activeFocusId} />
        {onSelectedIdsChange && (
          <RubberBand
            suppressClickRef={suppressPaneClickRef}
            onSelect={(added) => {
              const next = new Set(selectedIds ?? new Set<string>());
              for (const id of added) next.add(id);
              onSelectedIdsChange(next);
            }}
          />
        )}
        <Controls position={isDesktop ? "bottom-left" : "top-left"} showInteractive={false}>
          {(onUndo || onRedo) && (
            <>
              <button className="react-flow__controls-button sorack-ctrl-stroke" onClick={() => onUndo?.()} disabled={!canUndo} title="Undo (⌘Z)" aria-label="Undo">{undoIcon}</button>
              <button className="react-flow__controls-button sorack-ctrl-stroke" onClick={() => onRedo?.()} disabled={!canRedo} title="Redo (⌘⇧Z)" aria-label="Redo">{redoIcon}</button>
            </>
          )}
        </Controls>
        <MiniMap
          pannable
          zoomable
          position={isDesktop ? "bottom-right" : "top-right"}
          style={{
            width: isDesktop ? 160 : 110,
            height: isDesktop ? 110 : 75,
          }}
          nodeStrokeWidth={1}
        />
      </ReactFlow>
    </div>
  );
}
