// Phase 3A.2 — design's icon-card silhouette inside React Flow.
// Phase 3B: drag-to-reparent (drop on a node = child of it).
// Phase 3C: dagre keeps the layout automatic, BUT the layout only
// recomputes when the graph *structure* changes (nodes added/removed/
// reparented) — never on a plain name/icon/status edit. That kills the
// "cards jump around when I rename something" feeling while still
// auto-tidying the tree. Positions are not user-owned; a drag is purely
// a reparent gesture and the node snaps back into the dagre layout.
// @ts-nocheck — Phase 3 POC.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
  useNodesInitialized,
  useStore,
  useViewport,
  type Node as RFNode,
  type Edge as RFEdge,
  type NodeChange,
  type Connection,
} from "@xyflow/react";
import dagre from "@dagrejs/dagre";
import "@xyflow/react/dist/style.css";
import { useDorack } from "@/lib/data-source/DorackData";
import { siblingSort, appendToSiblings } from "@/lib/sort";
import { useIsDesktop } from "@/lib/use-is-desktop";
import { iconForNode, kindLabelForType } from "@/lib/icon-map";
import {
  computeAnchoredPositions,
  computeExpandedNamespaceBoxes,
  computeVisibleTopology,
  isNodeMapCollapsed,
  isVirtualPlatformGroupId,
  synthesizePlatformTierMap,
  type CollapseOverrides,
  type ExpandedNamespaceBox,
} from "@/lib/topology-collapse";
import { DorackNode } from "./DorackNode";
import { DorackEdge } from "./DorackEdge";
import { history } from "@/lib/history";
import { HistoryButton } from "./HistoryButton";
import { OffscreenNodes } from "./OffscreenNodes";
import { softwareIds } from "@/features/lab/node-detail-schema";

const NODE_W = 200;
// Two controls plus three 8px gaps. Keep this space stable when a fault clears.
const BRANCH_SPACE = 156;
// What a folded card really shows beside it: its +N, and its faults if any.
const branchControls = (issues: number) => issues ? 9 + 44 + 8 + 88 : 9 + 44;
// Room between columns. Dagre centres a rank, so half of BRANCH_SPACE is also
// left of it: this keeps a group box around fault buttons clear of the next.
const RANK_GAP = 108;
const PATH_COLUMN = NODE_W + 56;
const NODE_H = 64;
const PATH_ROW = NODE_H + 28;
// Software badges share the kind row inside DorackNode (logos sit next to the
// KIND label), so every node has the same layout height. Uniform height = same
// rank center y in dagre = straight parent→child edges, regardless of whether
// either end runs software.
const nodeHeight = (_node: any): number => NODE_H;

const nodeTypes = { dorack: DorackNode };
const edgeTypes = { dorack: DorackEdge };

// Phase 3D + H2 edge typing. `contains` stays implicit (derived from
// node.parentId) — DB rows of any other type are explicit relationships.
// `runs_on` models many-to-many cluster/workload hosting across multiple
// physical hosts or VMs without forcing a single-parent tree distortion.
const EDGE_STYLES: Record<string, { stroke: string; strokeDasharray?: string; strokeWidth: number }> = {
  contains: { stroke: "var(--tree-line)", strokeWidth: 1.5 },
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
  compact = false,
  collapsed?: Set<string>,
): Map<string, { x: number; y: number }> {
  const g = new dagre.graphlib.Graph();
  g.setGraph({ rankdir: "LR", nodesep: 44, ranksep: RANK_GAP, marginx: 24, marginy: 24 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const id of ids) g.setNode(id, { width: NODE_W + (collapsed?.has(id) ? BRANCH_SPACE : 0), height: heightOf(id) });
  for (const e of edges) g.setEdge(e.source, e.target);
  const out = new Map<string, { x: number; y: number }>();
  if (compact) {
    // Pack disconnected networks vertically. A simple chain can turn back
    // on itself every two cards without crossing another connection.
    let top = 24;
    for (const group of dagre.graphlib.alg.components(g)) {
      const part = new dagre.graphlib.Graph();
      part.setGraph({ rankdir: "LR", nodesep: 40, ranksep: 88 });
      part.setDefaultEdgeLabel(() => ({}));
      for (const id of group) part.setNode(id, { width: NODE_W, height: heightOf(id) });
      for (const id of group) for (const target of g.successors(id) ?? []) part.setEdge(id, target);
      const chain = group.length > 2 && part.edgeCount() === group.length - 1 &&
        group.every(id => part.inEdges(id).length <= 1 && part.outEdges(id).length <= 1);
      if (chain) {
        dagre.graphlib.alg.topsort(part).forEach((id, index) => {
          const row = Math.floor(index / 2);
          const col = (row + index) % 2;
          out.set(id, { x: col * (NODE_W + 88), y: top + row * (NODE_H + 72) });
        });
        top += Math.ceil(group.length / 2) * (NODE_H + 72) - 24;
        continue;
      }
      dagre.layout(part);
      if (part.graph().width > NODE_W * 2 + 88) {
        part.setGraph({ rankdir: "TB", nodesep: 32, ranksep: 80 });
        dagre.layout(part);
      }
      const left = (NODE_W * 2 + 88 - part.graph().width) / 2;
      for (const id of group) {
        const p = part.node(id);
        out.set(id, { x: left + p.x - NODE_W / 2, y: top + p.y - heightOf(id) / 2 });
      }
      top += part.graph().height + 48;
    }
    return out;
  }
  dagre.layout(g);
  for (const id of ids) {
    const p = g.node(id);
    // Dagre reserves room for fold controls in the rank. Align the card
    // bodies on the same centerline regardless of their control widths.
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
  connections?: boolean;
  left?: number; // where the sidebar ends and the map begins, in pixels
  linkedIds?: Set<string>;
  selectedId?: string | null;
  fromMap?: boolean;
  onOpenBranch?: (id: string, filter: string) => void;
  onSelect?: (id: string | null) => void;
  onNodeContextMenu?: (e: React.MouseEvent, nodeId: string) => void;
  onPaneContextMenu?: (e: React.MouseEvent) => void;
  onConnect?: (conn: { source: string; target: string }, position: { x: number; y: number }) => void;
  onEditEdge?: (id: string) => void;
  editingEdge?: string;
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
  readOnly?: boolean; // nothing can be moved, connected or selected as a group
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

const MAP_COLLAPSE_LS_KEY = "dorack-map-collapse-v1";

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

// The path is a read-only projection. Draw its straight hierarchy links in
// flow coordinates so they do not depend on measurement of the hidden map.
function PathLines({ items }: { items: RFNode[] }) {
  const { x, y, zoom } = useViewport();
  const end = items[items.length - 1].position;
  return <svg className="dorack-ns-backdrop-layer path-lines" aria-hidden="true"
    width={end.x + NODE_W} height={end.y + NODE_H}
    style={{ transform: `translate(${x}px, ${y}px) scale(${zoom})` }}>
    {items.slice(1).map((item, i) => {
      const start = items[i].position;
      const vertical = start.x === item.position.x;
      return <line key={item.id} stroke="var(--tree-line)" strokeWidth={2}
        x1={start.x + (vertical ? NODE_W / 2 : NODE_W)} y1={start.y + (vertical ? NODE_H : NODE_H / 2)}
        x2={item.position.x + (vertical ? NODE_W / 2 : 0)} y2={item.position.y + (vertical ? 0 : NODE_H / 2)} />;
    })}
  </svg>;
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
      className="dorack-ns-backdrop-layer"
      style={{ transform: `translate(${x}px, ${y}px) scale(${zoom})` }}
      aria-hidden="true"
    >
      {boxes.map((b) => (
        <div
          key={b.parentId}
          className={
            `dorack-ns-group-box` +
            `${b.isTierGroup ? " is-tier-group" : ""}` +
            `${selectedId === b.parentId ? " is-focused" : ""}`
          }
          style={{ left: b.x, top: b.y, width: b.width, height: b.height }}
        >
          <span className="dorack-ns-group-label">
            {b.kindLabel ?? kindLabelForType("k8s_namespace")} · {b.label}
          </span>
        </div>
      ))}
    </div>
  );
}

// The inspector resizes the canvas. Keep the camera still for map picks,
// but reveal targets reached via the tree, search, alerts or direct links.
function MapViewport({ left, pathId, pathLength, vertical, selectedId, connections, layoutKey, fromMap, focus, fitToggle }) {
  const rf = useReactFlow();
  const ready = useNodesInitialized();
  const width = useStore(state => state.width);
  const height = useStore(state => state.height);
  const { x: viewX, y: viewY, zoom } = useViewport();
  const { t } = useTranslation();
  const canvas = useStore(state => state.domNode);
  const overview = zoom < 0.85;
  useEffect(() => {
    if (!canvas) return;
    canvas.toggleAttribute("data-overview", overview);
    return () => canvas.removeAttribute("data-overview");
  }, [canvas, overview]);
  const previous = useRef('');
  const lastPanel = useRef({ width: 0, height: 0 });
  const lastRequest = useRef('');
  const handledFocus = useRef(null);
  const prior = useRef<ReturnType<typeof rf.getViewport> | null>(null);
  const activePath = useRef<string | null>(null);
  // Folding the sidebar moves the map's left edge. Move the camera the other
  // way before the browser paints, so the cards stay put on the screen.
  const edge = useRef(left);
  const kept = useRef('');
  useLayoutEffect(() => {
    const by = edge.current - left;
    edge.current = left;
    if (!by) return;
    const view = rf.getViewport();
    let x = by;
    // Coming back, the sidebar may cover cards. Make just enough room for
    // them, unless this is the very view it was folded from.
    if (by < 0 && kept.current !== JSON.stringify(view)) {
      const first = Math.min(...rf.getNodes().flatMap(n => {
        const start = view.x + n.position.x * view.zoom, top = view.y + n.position.y * view.zoom;
        const seen = start + (n.width ?? NODE_W) * view.zoom > 0 && start < width && top + NODE_H * view.zoom > 0 && top < height;
        return seen ? [start] : [];
      }));
      x = Math.min(0, Math.max(by, 14 - first));
    }
    const next = { ...view, x: view.x + x };
    kept.current = JSON.stringify(next);
    void rf.setViewport(next);
    if (prior.current) prior.current = { ...prior.current, x: prior.current.x + x };
    lastPanel.current.width += by;
  }, [left, rf]);
  useEffect(() => {
    if ((!ready && !pathId) || !width || !height) return;
    const id = requestAnimationFrame(() => {
      // A rapid double click can arrive before ResizeObserver has reported
      // the inspector's new footprint. Wait for React Flow's next measurement.
      if (canvas && (width !== canvas.offsetWidth || height !== canvas.offsetHeight)) return;
      const signature = JSON.stringify([window.innerWidth, window.innerHeight, connections && layoutKey, pathLength, vertical]);
      const previousView = previous.current;
      // Tree jumps and issue shortcuts must keep their scope visible beside
      // the inspector. A card pick or closing the sheet preserves the camera.
      const resize = previousView !== signature || (!!activePath.current && !pathId) ||
        (selectedId && !fromMap && (lastPanel.current.width !== width || lastPanel.current.height !== height));
      lastPanel.current = { width, height };
      previous.current = signature;
      const request = JSON.stringify([selectedId, !!fromMap]);
      const asked = lastRequest.current !== request;
      lastRequest.current = request;
      const node = selectedId && rf.getNode(selectedId);
      if (pathId) {
        if (!activePath.current && previousView) prior.current = rf.getViewport();
        if (activePath.current !== pathId || resize) {
          activePath.current = pathId;
          // The previous render may still be measured. The temporary path
          // has fixed card geometry and never depends on those stale bounds.
          const w = NODE_W + (vertical ? 0 : (pathLength - 1) * PATH_COLUMN);
          const h = NODE_H + (vertical ? (pathLength - 1) * PATH_ROW : 0);
          const available = Math.max(64, height - (vertical ? 168 : 140));
          const zoom = Math.max(.1, Math.min(1, (width - 40) / w, available / h));
          rf.setViewport({ x: (width - w * zoom) / 2, y: 72 + (available - h * zoom) / 2, zoom });
        }
        return;
      }
      if (activePath.current) {
        activePath.current = null;
        if (prior.current) {
          rf.setViewport(prior.current);
          prior.current = null;
          return;
        }
      }
      if (resize) {
        const nodes = rf.getNodes();
        const bounds = rf.getNodesBounds(nodes);
        for (const n of nodes) {
          if (n.data.isCollapsed) bounds.width = Math.max(bounds.width, n.position.x - bounds.x + (n.width ?? NODE_W) + (n.data.compactTree ? 132 : BRANCH_SPACE));
        }
        if (nodes.some(n => n.data.compactTree)) {
          bounds.x -= 24;
          bounds.width += 24;
        }
        const usableHeight = height - 56;
        const fit = Math.min(1, (width - 28) / bounds.width, (usableHeight - 32) / bounds.height);
        const compact = nodes.some(n => n.data.compactTree);
        let pairWidth = 2 * NODE_W + (connections ? 88 : RANK_GAP + BRANCH_SPACE);
        if (!compact && !connections && width < 600) {
          // A folded sibling increases the distance between column centres.
          // Measure that distance and reserve only the controls actually shown.
          const next = nodes.reduce((x, n) => n.position.x >= bounds.x + NODE_W
            ? Math.min(x, n.position.x) : x, Infinity);
          if (Number.isFinite(next)) {
            const controls = nodes.reduce((space, n) => {
              if (n.position.x !== next || !n.data.hasChildren) return space;
              const issues = n.data.isCollapsed && n.data.rollupIssueCount;
              return Math.max(space, issues ? BRANCH_SPACE : 9 + 44);
            }, 0);
            pairWidth = next - bounds.x + NODE_W + controls;
          }
        }
        const min = compact ? Math.min(1, (width - 20) / bounds.width)
          : Math.min(connections ? 0.70 : 0.75, (width - 28) / pairWidth);
        const z = Math.max(min, fit);
        // Keep nearby cards visible even when the selection is at the edge.
        const offset = (size: number, extent: number, focus: number, inset: number) => {
          const space = size - extent * z;
          if (space >= 2 * inset) return space / 2;
          return Math.min(inset, Math.max(space - inset, size / 2 - focus * z));
        };
        const x = offset(width, bounds.width, node ? node.position.x + (node.width ?? NODE_W) / 2 - bounds.x : 0, 14);
        const y = offset(usableHeight, bounds.height, node ? node.position.y + NODE_H / 2 - bounds.y : 0, 16);
        rf.setViewport({ x: x - bounds.x*z, y: y - bounds.y*z, zoom: z });
        return;
      }
      if (!node) return;
      const explicit = focus?.id === selectedId && focus !== handledFocus.current;
      // Only the sidebar moved, or the data was read again.
      if (!explicit && (fromMap || !asked)) return;
      const v = rf.getViewport();
      const x = node.position.x + (node.width ?? NODE_W) / 2;
      const y = node.position.y + (node.height ?? NODE_H) / 2;
      const z = Math.max(v.zoom, connections ? Math.min(0.70, (width - 28) / (2 * NODE_W + 88)) : 0.85);
      if (explicit) handledFocus.current = focus;
      if (explicit || z !== v.zoom || Math.abs(x*z + v.x - width/2) + NODE_W*z/2 > width/2 - 12 ||
          Math.abs(y*z + v.y - height/2) + NODE_H*z/2 > height/2 - 24) {
        rf.setCenter(x, y, { zoom: z, duration: 180 });
      }
    });
    return () => cancelAnimationFrame(id);
  }, [ready, pathId, pathLength, vertical, selectedId, width, height, rf, layoutKey, connections, fromMap, focus, canvas]);
  // Phones have no room to compare, so fitting keeps the view it replaced.
  // Moving on from the fitted view makes the button fit again.
  const [back, setBack] = useState<ReturnType<typeof rf.getViewport> | null>(null);
  const fitted = useRef<ReturnType<typeof rf.getViewport> | null>(null);
  const moved = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) > 40 || Math.abs(a.zoom / b.zoom - 1) > 0.05;
  useEffect(() => {
    if (!fitted.current || !moved({ x: viewX, y: viewY, zoom }, fitted.current)) return;
    fitted.current = null;
    setBack(null);
  }, [viewX, viewY, zoom]);
  const fit = async () => {
    const from = rf.getViewport();
    await rf.fitView({ padding: 0.14, maxZoom: 1 });
    const to = rf.getViewport();
    if (!moved(from, to)) return;
    fitted.current = to;
    setBack(from);
  };
  const restore = () => {
    fitted.current = null;
    setBack(null);
    void rf.setViewport(back, { duration: 180 });
  };
  return <>
    <button className="map-zoom-value react-flow__controls-button" title={t("topology.fit")}
      onClick={() => void fit()}>{Math.round(zoom * 100)}%</button>
    {fitToggle && <button type="button" data-testid="map-fit" data-back={!!back || undefined}
      className="map-fit react-flow__controls-button react-flow__controls-fitview"
      onClick={() => back ? restore() : void fit()}>{t(back ? "topology.back" : "topology.showAll")}</button>}
  </>;
}

export function TopologyFlow({ connections = false, left = 0, linkedIds, selectedId = null, fromMap, onOpenBranch, onSelect, onNodeContextMenu, onPaneContextMenu, onConnect, onEditEdge, editingEdge, onEdgeContextMenu, isDimmed, selectedIds, onSelectedIdsChange, onUndo, onRedo, canUndo, canRedo, undoIcon, redoIcon, onCreateFirstNode, readOnly = false }: Props = {}) {
  const { t } = useTranslation();
  const { NODES, EDGES, inventoryRead, updateNode, bulkUpdate } = useDorack();
  const isDesktop = useIsDesktop();
  const [showMini, setShowMini] = useState(false);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [focusedVirtualId, setFocusedVirtualId] = useState<string | null>(null);
  const suppressPaneClickRef = useRef<boolean>(false);
  const [focus, setFocus] = useState<{ id: string } | null>(null);
  const lastTap = useRef<{ id: string; at: number; x: number; y: number } | null>(null);

  // H1b + H2: Map-only subtree collapse + virtual Platform namespace grouping
  const [collapseOverrides, setCollapseOverrides] = useState<CollapseOverrides>(() =>
    loadCollapseOverrides(),
  );
  const prevPosMapRef = useRef<Map<string, { x: number; y: number }>>(new Map());
  const pendingAnchorRef = useRef<string | null>(null);
  const layoutOffsetRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  const platformGroupLabel = t("map.platformGroupName", { defaultValue: "Platform" });
  const { mapNodes } = useMemo(
    () => {
      if (!connections) return synthesizePlatformTierMap(NODES, platformGroupLabel);
      // Use real endpoints even when the structure view has folded their
      // namespace. Keep an isolated selection visible for the first link.
      const ids = new Set(linkedIds);
      if (!ids.size) Object.keys(NODES).forEach(id => ids.add(id));
      if (selectedId && NODES[selectedId]) ids.add(selectedId);
      return { mapNodes: Object.fromEntries(Array.from(ids, id =>
        [id, { ...NODES[id], parentId: null, children: [] }])) };
    },
    [connections, NODES, linkedIds, selectedId, platformGroupLabel],
  );

  useEffect(() => {
    try {
      localStorage.setItem(MAP_COLLAPSE_LS_KEY, JSON.stringify(collapseOverrides));
    } catch {}
  }, [collapseOverrides]);

  useEffect(() => {
    if (selectedId) setFocusedVirtualId(null);
  }, [selectedId]);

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

  // On a narrow screen a single cluster with folded namespaces reads
  // vertically, with the hierarchy rail on the left and actions on the right.
  const [screenWidth, setScreenWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const resize = () => setScreenWidth(window.innerWidth);
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  const compactTree = !connections && !isDesktop && visTopo.visibleIds.size > 2 &&
    Array.from(visTopo.visibleIds).every(id =>
      mapNodes[id]?.type === "k8s_cluster" || mapNodes[mapNodes[id]?.parentId]?.type === "k8s_cluster") &&
    Array.from(visTopo.visibleIds).filter(id => !mapNodes[id]?.parentId).length === 1;

  const cardWidth = compactTree ? Math.max(136, Math.min(NODE_W, screenWidth - 180)) : NODE_W;
  // Layout signature — ONLY the visible structure + collapsed flags affect
  // dagre positions, so name / icon / status edits never reshuffle cards.
  const layoutKey = useMemo(() => {
    const structure = (Object.values(mapNodes) as any[])
      .filter((n) => visTopo.visibleIds.has(n.id))
      .map(
        (n) =>
          `${n.id}:${n.parentId ?? ""}:${n.meta?.orderIdx ?? ""}:${visTopo.collapsedSet.has(n.id) ? "C" : "E"}`,
      )
      .sort()
      .join("|");
    if (!connections) return (compactTree ? "compact:" + cardWidth : "") + structure;
    return JSON.stringify([structure, isDesktop, visTopo.proxiedEdges.map(e => [e.sourceId, e.targetId])]);
  }, [cardWidth, compactTree, connections, isDesktop, mapNodes, visTopo]);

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
        data: { dorackType: "contains", source: n.parentId, target: n.id, dbId: null },
        style: styleForEdgeType("contains"),
      }));

    const sourceIds = new Set(rfEdges.map((e) => e.source));
    const targetIds = new Set(rfEdges.map((e) => e.target));

    const links = connections
      ? visTopo.proxiedEdges.map(e => ({ source: e.sourceId, target: e.targetId }))
      : rfEdges;
    const rawDagrePos = dagrePositions(all.map((n) => n.id), links,
      (id) => nodeHeight(mapNodes[id]), connections && !isDesktop, visTopo.collapsedSet);
    if (compactTree) {
      const ordered = [...all].sort((a, b) => Number(!!a.parentId) - Number(!!b.parentId));
      ordered.forEach((n, index) => rawDagrePos.set(n.id, { x: 32, y: 24 + index * 84 }));
    }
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
        type: "dorack",
        width: cardWidth,
        height: nodeHeight(n),
        draggable: !connections && !isVirtual,
        connectable: !isVirtual && !readOnly,
        data: {
          name: n.name,
          kind: n.kind ?? n.type,
          status: n.status,
          monitored: n.monitored,
          isVirtual,
          compactTree,
          isRoot: !targetIds.has(n.id),
          isLeaf: !sourceIds.has(n.id) && !hasKids,
          iconKind: iconForNode(n),
          software: isVirtual ? [] : softwareIds(n),
          meta: isVirtual ? undefined : n.meta,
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
      const focused = editingEdge ? pe.dbId === editingEdge :
        !!activeFocusId &&
        (pe.sourceId === activeFocusId ||
          pe.targetId === activeFocusId ||
          pe.underlyingNodeIds.includes(activeFocusId));
      const base = connections ? {
        stroke: !activeFocusId || focused ? "var(--accent)" : "var(--fg-3)",
        strokeWidth: 1.5,
        strokeDasharray: ["mounts", "runs_on"].includes(pe.type) ? "5 4" : undefined,
      } : styleForEdgeType(pe.type);
      return {
        id: pe.id,
        source: pe.sourceId,
        target: pe.targetId,
        type: "dorack",
        animated: !connections && focused && pe.type === "depends",
        zIndex: focused ? 1000 : 0,
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 16,
          height: 16,
          color: connections || focused ? base.stroke : "var(--fg-4)",
        },
        data: {
          dorackType: pe.type,
          dbId: pe.dbId,
          edit: pe.dbId && onEditEdge ? () => onEditEdge(pe.dbId) : undefined,
          sourceId: pe.sourceId,
          targetId: pe.targetId,
          label: t(`edgeActions.relation.${pe.type}`, { defaultValue: pe.type }) + pe.label.slice(pe.type.length),
          focused: focused || (connections && !activeFocusId),
        },
        style: {
          ...base,
          opacity: focused || (connections && !activeFocusId) ? 1 : connections ? 0.55 : activeFocusId ? 0.28 : 0.46,
          strokeWidth: focused ? base.strokeWidth + 0.5 : base.strokeWidth,
        },
      };
    });
  }, [visTopo.proxiedEdges, activeFocusId, connections, t, editingEdge, onEditEdge]);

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
      ? edges.filter((e) => !((e.data as any)?.dorackType === "contains" && hiddenParentTargets.has(e.target as string)))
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
      controlSpace: id => visTopo.collapsedSet.has(id)
        ? branchControls(visTopo.rollupByParent.get(id)?.issueCount ?? 0) : 0,
      nodeHeight: NODE_H,
    });
  }, [mapNodes, visTopo.visibleIds, visTopo.collapsedSet, visTopo.rollupByParent, posNodes]);

  // Project a hidden selection without changing saved folds, drag positions
  // or the full layout. Skip virtual groups in the real parent chain.
  const path = useMemo(() => {
    if (connections || !selectedId || !NODES[selectedId] || visTopo.visibleIds.has(selectedId)) return null;
    const ids: string[] = [];
    const seen = new Set<string>();
    let cursor = NODES[selectedId];
    while (cursor && !seen.has(cursor.id)) {
      ids.push(cursor.id);
      seen.add(cursor.id);
      cursor = NODES[cursor.parentId];
    }
    ids.reverse();
    const items: RFNode[] = ids.map((id, index) => ({
      id, type: "dorack", width: NODE_W, height: NODE_H,
      position: isDesktop ? { x: index * PATH_COLUMN, y: 0 } : { x: 0, y: index * PATH_ROW },
      data: { isRoot: index === 0, isLeaf: index === ids.length - 1, vertical: !isDesktop },
    }));
    return { items };
  }, [connections, isDesktop, NODES, selectedId, visTopo.visibleIds]);

  const nodes = useMemo(
    () => (path?.items ?? posNodes).map((n) => {
      const live = mapNodes[n.id];
      const isVirtual = Boolean(live?.isVirtual);
      const rollup = !path ? visTopo.rollupByParent.get(n.id) : undefined;
      const isInBulkSet = !isVirtual && (selectedIds?.has(n.id) ?? false);
      const dimmed = isDimmed
        ? isVirtual
          ? (visTopo.childrenByParent.get(n.id) ?? []).every((cid) => isDimmed(cid))
          : isDimmed(n.id)
        : false;
      return {
        ...n,
        draggable: !path && !connections && !isVirtual,
        connectable: !path && !isVirtual && !readOnly,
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
          meta: isVirtual ? undefined : live?.meta,
          tags: (live?.tags as string[] | undefined) ?? n.data.tags ?? [],
          isDropTarget: n.id === dropTargetId,
          dimmed: !path && dimmed,
          maintenance: !!live?.meta?.maintenance,
          currentHealth: live?.currentHealth,
          hasChildren: !!rollup?.hasChildren,
          isCollapsed: !!rollup?.isCollapsed,
          hiddenCount: rollup?.badgeCount ?? rollup?.hiddenCount ?? 0,
          rollupIssueCount: rollup?.issueCount ?? 0,
          rollupErrors: rollup?.errCount ?? 0,
          onOpenIssues: (filter: string) => onOpenBranch?.(n.id, filter),
          rollupWorstStatus: rollup?.worstStatus ?? null,
          onToggleCollapse: () => toggleNodeCollapse(n.id),
        },
      };
    }),
    [path, connections, onOpenBranch, posNodes, selectedId, focusedVirtualId, dropTargetId, mapNodes, isDimmed, selectedIds, visTopo.rollupByParent, visTopo.childrenByParent, toggleNodeCollapse],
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
      id: d.dbId,
      sourceId: edge.source,
      targetId: edge.target,
      type: d.dorackType ?? "depends",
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

  // The workspace shows the read status, including failures with cached data.
  if (!nodes.length && (inventoryRead.pending || inventoryRead.failed)) return null;

  if (nodes.length === 0) {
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
          {canRedo && onRedo && (
            <button className="tf-empty-redo" data-testid="map-empty-redo" onClick={onRedo}>
              {redoIcon}{t("action.redo")} · {history.preview("redo")?.targets[0]}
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
      {path && <div className="map-path">
        <span>{t("branch.path")}</span>
        <button onClick={() => onSelect?.(null)}>{t("branch.restore")}</button>
      </div>}
      <ReactFlow
        nodes={nodes}
        edges={path ? [] : visibleEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        fitView
        fitViewOptions={{ padding: 0.14, minZoom: 0.1, maxZoom: 1 }}
        minZoom={0.1}
        maxZoom={2}
        proOptions={{ hideAttribution: true }}
        deleteKeyCode={null}
        selectionKeyCode={null}
        multiSelectionKeyCode={null}
        zoomOnDoubleClick={false}
        onNodeClick={(e, node) => {
          // Touch browsers do not consistently dispatch dblclick. Only accept
          // a second tap on the same body, near the first, with no modifier.
          const tap = lastTap.current;
          lastTap.current = null;
          const modifier = e.metaKey || e.ctrlKey || e.shiftKey || e.altKey;
          if (!modifier && !path && e.detail > 0) {
            const touch = e.nativeEvent.pointerType === "touch" || e.nativeEvent.sourceCapabilities?.firesTouchEvents;
            if (e.detail === 2 || (touch && tap?.id === node.id && e.timeStamp - tap.at < 350 &&
                Math.hypot(e.clientX - tap.x, e.clientY - tap.y) <= 20)) {
              setFocus({ id: node.id });
              if (activeFocusId === node.id) return;
            } else if (touch) {
              lastTap.current = { id: node.id, at: e.timeStamp, x: e.clientX, y: e.clientY };
            }
          }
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
          lastTap.current = null;
          if (suppressPaneClickRef.current) {
            suppressPaneClickRef.current = false;
            return;
          }
          setFocusedVirtualId(null);
          onSelect?.(null);
          onSelectedIdsChange?.(new Set());
        }}
        onNodesChange={path ? undefined : onNodesChange}
        onNodeContextMenu={(e, node) => onNodeContextMenu?.(e, node.id)}
        onPaneContextMenu={(e) => onPaneContextMenu?.(e as any)}
        onEdgeClick={(_, edge) => {
          const id = edge.data?.dbId;
          if (typeof id === "string") onEditEdge?.(id);
        }}
        onEdgeContextMenu={onEdgeContextMenuHandler}
        onConnect={onConnectHandler}
        onNodeDragStart={onNodeDragStart}
        onNodeDrag={onNodeDrag}
        onNodeDragStop={onNodeDragStop}
        panOnDrag={true}
        nodesDraggable={!connections && !path && !readOnly}
        zoomOnPinch={true}
      >
        <Background gap={24} size={1} color="var(--dot)" />
        {path ? <PathLines items={path.items} /> : <NamespaceGroupBackdrop boxes={expandedBoxes} selectedId={activeFocusId} />}
        {!path && !readOnly && onSelectedIdsChange && (
          <RubberBand
            suppressClickRef={suppressPaneClickRef}
            onSelect={(added) => {
              const next = new Set(selectedIds ?? new Set<string>());
              for (const id of added) next.add(id);
              onSelectedIdsChange(next);
            }}
          />
        )}
        {!isDesktop && !path && <OffscreenNodes />}
        <Controls position="bottom-right" orientation="horizontal" showInteractive={false} showFitView={isDesktop} fitViewOptions={{ padding: 0.14, maxZoom: 1 }}>
          <MapViewport left={left} focus={focus} fromMap={fromMap || !!focusedVirtualId} pathId={path ? selectedId : null} pathLength={path?.items.length ?? 0} vertical={!isDesktop} selectedId={activeFocusId} connections={connections} layoutKey={layoutKey} fitToggle={!isDesktop} />
          <button className="react-flow__controls-button dorack-ctrl-stroke map-mini-toggle"
            aria-label={t("topology.mini")} title={t("topology.mini")} aria-pressed={showMini}
            onClick={() => setShowMini(v => !v)}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"><rect x="1" y="2" width="14" height="12" rx="1"/><path d="M3 5h4v2H3zM9 9h4v2H9z"/></svg>
          </button>
          {(onUndo || onRedo) && (
            <>
              <HistoryButton direction="undo" enabled={canUndo} perform={onUndo} nodes={NODES}>{undoIcon}</HistoryButton>
              <HistoryButton direction="redo" enabled={canRedo} perform={onRedo} nodes={NODES}>{redoIcon}</HistoryButton>
            </>
          )}
        </Controls>
        {showMini && <MiniMap
          pannable
          zoomable
          position="top-right"
          style={{
            width: isDesktop ? 160 : 110,
            height: isDesktop ? 110 : 75,
          }}
          nodeStrokeWidth={1}
        />}
      </ReactFlow>
    </div>
  );
}
