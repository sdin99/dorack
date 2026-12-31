// Single hook (useDorack) that returns inventory + helpers + mutations.
// React Query handles fetching / caching / refetching; description overrides
// are kept client-side (localStorage) via data.tsx.
// @ts-nocheck — same scope as the design components it serves.
import { createContext, memo, useContext, useEffect, useMemo, type ReactNode } from "react";
import {
  useQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import {
  fetchInventory,
  type CollectorInfo,
  type ArchivedNode,
  type ApiNode,
  fetchRunbooks,
  fetchAlerts,
  fetchGitStatus,
  changeTopology,
  type TopologyPlan,
  updateNode,
  updateBatch,
  createRunbook,
  updateRunbook,
  WriteError,
  deleteRunbook,
  type NodeCreatePayload,
  type NodeUpdatePayload,
  type RunbookCreatePayload,
  type RunbookUpdatePayload,
  type ApiEdge,
  type ApiRunbook,
} from "./api";
import { useAuth } from "@/lib/auth/AuthProvider";
import { history, inverse, identity, recordEdit } from "@/lib/history";
import { siblingSort } from "@/lib/sort";
import { slugify, uniqueSlug } from "@/lib/slug";
import { getOverride, setOverride } from "@/lib/data";
import { findOutages, type Outage } from "../../../../api/src/health/causes";

// ──────────────────────────────────────────────────────────────────────

// FAVORITES persist as a quick-jump list in localStorage. Will move to
// DB once user accounts land (Phase 4+).
const FAV_LS_KEY = "dorack-favorites-v1";
function loadFavorites(): string[] {
  try {
    return JSON.parse(localStorage.getItem(FAV_LS_KEY) || "[]");
  } catch {
    return [];
  }
}

// ──────────────────────────────────────────────────────────────────────
// Context type matches the legacy mock data shape so consumers can keep
// using `NODES[id]` / `getChildren(id)` / `searchAll(q)` unchanged.

export type SearchHit =
  | { type: "node"; id: string; label: string; kind: string; status?: string; tags: string[]; matchedTag?: string }
  | { type: "runbook"; id: string; label: string; category: ApiRunbook["category"]; status: ApiRunbook["status"] };

interface DorackData {
  NODES: Record<string, any>;
  // Explicit (DB-stored) edges, type ∈ {depends, mounts, routes, ...}.
  // Parent→child 'contains' edges are NOT here — they're derived from
  // node.parentId. See TopologyFlow for the merge.
  EDGES: ApiEdge[];
  archivedNodes: ArchivedNode[];
  refreshNodes: () => Promise<unknown>;
  collector?: CollectorInfo;
  RUNBOOKS: Record<string, ApiRunbook & { state: string; md: string; updated: string; tags: string[] }>;
  runbookLoading: boolean;
  runbookError: boolean;
  retryRunbooks: () => void;
  ALERTS: any[];
  // The failures among them that need action, each below what caused it.
  OUTAGES: Outage<any>[];
  FAVORITES: string[];

  // Git status (Phase 4) — read-only snapshot polled every 10s and
  // invalidated by SSE on snapshot change. Consumers render a badge
  // (Topbar) and the Settings → Git pane.
  gitStatus: import("./api").GitStatus | undefined;

  // helpers (closed over the current NODES/RUNBOOKS)
  getNode: (id: string) => any;
  getChildren: (id: string) => any[];
  getPath: (id: string) => any[];
  // Every match, nodes first. The view decides how many of each to show. Tags
  // narrow the nodes and list them all when there is no text. Runbooks have no
  // node tags, so only the text finds them.
  searchAll: (q: string, tags?: string[]) => SearchHit[];

  // description overrides (localStorage-backed)
  getOverride: typeof getOverride;
  setOverride: typeof setOverride;

  // Compound changes resolve after refreshing the inventory and recording the receipt.
  createNode: (payload: NodeCreatePayload) => Promise<void>;
  updateNode: (id: string, patch: NodeUpdatePayload) => Promise<any>;
  bulkUpdate: (items: Array<{ id: string; patch: NodeUpdatePayload }>) => Promise<void>;

  // Explicit edge changes share the node history.
  saveConnection: (plan: Extract<TopologyPlan, { kind: "edge" }>) => Promise<void>;
  // Runbook mutations (Epic 5 Phase 1b). File is the source of truth on disk;
  // these endpoints write the file + cache row, then react-query refetches.
  createRunbook: (payload: RunbookCreatePayload) => Promise<ApiRunbook>;
  updateRunbook: (row: ApiRunbook, patch: RunbookUpdatePayload) => Promise<ApiRunbook>;
  deleteRunbook: (id: string) => Promise<void>;
  // Sets node.name. If the node was created with meta.idAuto (an
  // auto-named "New" placeholder), this also re-slugs the id from the
  // new name and cascades parentId updates to all children, so the
  // id stops being "new" after the user names the node for real.
  // `opts.nextId` overrides the auto-derived slug (used by the new-node
  // setup form so the user can pick a non-slugified id). Caller is
  // responsible for collision-checking the override before passing it.
  // Returns the id the node now has (same id if no rekey happened).
  renameNode: (id: string, newName: string, opts?: { nextId?: string }) => Promise<string>;

  inventoryRead: ReadState;
  alertsRead: ReadState;
}

// Mirror the server's PATCH /api/nodes/:id merge so optimistic cache updates
// match what will be persisted (refetch reconciles any drift):
//   - top-level fields from patch overwrite, but null root meta keys are dropped
//   - meta is deep-merged one level; meta.manual is partial-merged with its own
//     null-key strip; incoming meta.observed is ignored (collector-owned)
function applyNodePatch(node: any, patch: any): any {
  const next: any = { ...node, ...patch };
  if (patch?.meta) {
    const curMeta = (node.meta ?? {}) as Record<string, any>;
    const incMeta = patch.meta as Record<string, any>;
    const merged: Record<string, any> = { ...curMeta };
    for (const [k, v] of Object.entries(incMeta)) {
      if (k === "observed") continue; // collector-owned; UI never writes it
      if (k === "manual" || k === "softwareSettings" || k === "softwareProbes") {
        const curManual = (curMeta[k] ?? {}) as Record<string, any>;
        const incManual = (v ?? {}) as Record<string, any>;
        const m: Record<string, any> = { ...curManual };
        for (const [mk, mv] of Object.entries(incManual)) {
          if (mv === null || mv === undefined) delete m[mk];
          else m[mk] = mv;
        }
        merged[k] = m;
        continue;
      }
      if (v === null || v === undefined) delete merged[k];
      else merged[k] = v;
    }
    next.meta = merged;
  }
  return next;
}

const DorackCtx = createContext<DorackData | null>(null);

// ──────────────────────────────────────────────────────────────────────

export interface ReadState {
  pending: boolean;
  failed: boolean;
  updated: number;
  fetching: boolean;
  retry: () => void;
}

function readState(query: {
  isPending: boolean; isError: boolean; dataUpdatedAt: number; isFetching: boolean; refetch: () => Promise<unknown>;
}): ReadState {
  return {
    pending: query.isPending, failed: query.isError, updated: query.dataUpdatedAt,
    fetching: query.isFetching, retry: () => { void query.refetch(); },
  };
}

function DataInner({ children }: { children: ReactNode }) {
  // Poll inventory so collector-written observed.* (health, k8s) shows live.
  // Small payload; structure-keyed layout means a same-shape refetch doesn't
  // disturb the map. The strip's "checked Ns ago" ticks client-side, so this
  // interval only governs how fast a real status CHANGE appears.
  const inv = useQuery({ queryKey: ["inventory"], queryFn: fetchInventory, retry: 1, refetchInterval: 5_000 });
  const rbs = useQuery({ queryKey: ["runbooks"], queryFn: fetchRunbooks });
  const als = useQuery({ queryKey: ["alerts"], queryFn: fetchAlerts, retry: 1, refetchInterval: 60_000 });
  // Git status — polled lightly so the badge picks up local dirty/clean
  // transitions from save→watcher→DB even between background fetches.
  // SSE invalidates this query whenever the server's snapshot changes.
  const { canEdit } = useAuth();
  const gitQ = useQuery({ queryKey: ["git-status"], queryFn: fetchGitStatus, refetchInterval: 10_000, enabled: canEdit });

  const qc = useQueryClient();
  const invalidateInventory = () => qc.invalidateQueries({ queryKey: ["inventory"] });
  const refreshNodes = () => Promise.all([invalidateInventory(), qc.invalidateQueries({ queryKey: ["alerts"] })]);
  const topologyM = useMutation({
    mutationFn: ({ plan, node }: { plan: TopologyPlan; node?: NodeCreatePayload }) => changeTopology(plan, node),
    onSettled: invalidateInventory,
  });
  const batchM = useMutation({
    mutationFn: (items: Parameters<typeof updateBatch>[0]) => updateBatch(items),
    onSettled: invalidateInventory,
  });
  const updateNodeM = useMutation({
    mutationFn: ({ node, patch }: { node: ApiNode; patch: NodeUpdatePayload }) => updateNode(node.id, patch, node),
    // Optimistic: apply the patch to the cached inventory immediately so the UI
    // (gallery checks, header type/icon, field edits) reflects the change
    // without waiting for the DB round-trip + refetch. The merge mirrors the
    // server PATCH (meta deep-merge, manual partial-merge, strip incoming
    // observed, drop null keys); the refetch in onSettled reconciles anyway, so
    // small divergences self-correct.
    onMutate: async ({ node: { id }, patch }: { node: ApiNode; patch: NodeUpdatePayload }) => {
      if (patch.id) return;
      await qc.cancelQueries({ queryKey: ["inventory"] });
      const prev = qc.getQueryData<any>(["inventory"]);
      qc.setQueryData<any>(["inventory"], (cur: any) => {
        if (!cur?.nodes) return cur;
        return {
          ...cur,
          nodes: cur.nodes.map((n: any) => (n.id === id ? applyNodePatch(n, patch) : n)),
        };
      });
      return { prev };
    },
    onError: (_e, _vars, ctx: any) => {
      if (ctx?.prev) qc.setQueryData(["inventory"], ctx.prev);
    },
    onSettled: (_row, _error, { patch }) => patch.id ? refreshNodes() : invalidateInventory(),
  });

  const invalidateRunbooks = () => qc.invalidateQueries({ queryKey: ["runbooks"] });
  // Local edits stay in the editor. The list and the external-change
  // detector must only observe rows confirmed by the server.
  const cacheRunbook = async (row: ApiRunbook) => {
    await qc.cancelQueries({ queryKey: ["runbooks"] });
    qc.setQueryData<ApiRunbook[]>(["runbooks"], rows => rows &&
      [row, ...rows.filter(other => other.id !== row.id)]);
    return invalidateRunbooks();
  };
  const createRunbookM = useMutation({ mutationFn: createRunbook, onSuccess: cacheRunbook });
  const updateRunbookM = useMutation({
    mutationFn: ({ row, patch }: { row: ApiRunbook; patch: RunbookUpdatePayload }) => updateRunbook(row, patch),
    onSuccess: cacheRunbook,
    // Someone else saved first. Bring their version in before the editor
    // hears about it, so that it can show the two side by side.
    onError: async error => {
      if (error instanceof WriteError && error.status === 412)
        await qc.refetchQueries({ queryKey: ["runbooks"] }, { throwOnError: true });
    },
  });
  const deleteRunbookM = useMutation({ mutationFn: deleteRunbook, onSuccess: invalidateRunbooks });

  // SSE — one long-lived EventSource per tab. Browser handles auto-reconnect
  // with exponential backoff; on each (re)connect the server emits a
  // `connected` event and we invalidate everything to catch up on anything
  // missed during the disconnect window. Subsequent events route to the
  // matching queryKey invalidation.
  useEffect(() => {
    const es = new EventSource("/api/events");
    const dbg = (...args: unknown[]) => { if (import.meta.env.DEV) console.log("[sse]", ...args); };
    const invalidateRb = (e: Event) => {
      dbg("runbook.changed", (e as MessageEvent).data);
      qc.invalidateQueries({ queryKey: ["runbooks"] });
      // A file changed → dirty count changes too. Without this the
      // git badge stays stale until the next 10s poll / 5min fetch.
      qc.invalidateQueries({ queryKey: ["git-status"] });
    };
    es.addEventListener("open", () => dbg("open"));
    es.addEventListener("connected", () => {
      dbg("connected — invalidating all");
      // The server also ends it when the role of this account changes.
      qc.invalidateQueries({ queryKey: ["me"] });
      qc.invalidateQueries({ queryKey: ["runbooks"] });
      qc.invalidateQueries({ queryKey: ["inventory"] });
      qc.invalidateQueries({ queryKey: ["alerts"] });
      qc.invalidateQueries({ queryKey: ["ai-changes"] });
      qc.invalidateQueries({ queryKey: ["jobs"] });
    });
    // Coalesce a burst of transitions from the same collector sweep.
    let pending: number | undefined;
    const refreshHealth = () => {
      if (pending !== undefined) return;
      pending = window.setTimeout(() => {
        pending = undefined;
        void refreshNodes();
      }, 100);
    };
    es.addEventListener("health.changed", refreshHealth);
    es.addEventListener("inventory.changed", refreshHealth);
    es.addEventListener("jobs.changed", () => { for (const queryKey of [["jobs"], ["monitoring", "events"]]) qc.invalidateQueries({ queryKey }); });
    es.addEventListener("ai.changed", () => { for (const key of ["ai-changes", "ai-nodes", "ai-connections"]) qc.invalidateQueries({ queryKey: [key] }); });
    es.addEventListener("runbook.changed", invalidateRb);
    es.addEventListener("runbook.deleted", (e) => {
      dbg("runbook.deleted", (e as MessageEvent).data);
      qc.invalidateQueries({ queryKey: ["runbooks"] });
      qc.invalidateQueries({ queryKey: ["git-status"] });
    });
    es.addEventListener("git.status_changed", () => {
      dbg("git.status_changed");
      qc.invalidateQueries({ queryKey: ["git-status"] });
    });
    es.addEventListener("ping", () => {}); // heartbeat, ignored
    es.onerror = () => {
      dbg("error / reconnect", { readyState: es.readyState });
      // Refused, so this browser is probably signed out. Elsewhere the next read would tell, here nobody waits for it.
      if (es.readyState === EventSource.CLOSED) qc.invalidateQueries({ queryKey: ["me"] });
    };
    return () => { window.clearTimeout(pending); es.close(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => () => history.clear(), []);

  const value = useMemo<DorackData>(() => {
    const current = (id: string) => {
      const row = inv.data?.nodes.find(n => n.id === id);
      if (!row) throw new Error("Node no longer active");
      return row;
    };
    const edit = (id: string, patch: NodeUpdatePayload) => {
      const node = current(id);
      return history.write(
        () => updateNodeM.mutateAsync({ node, patch }),
        row => recordEdit(node, row, patch),
      );
    };
    // Convert api arrays to the {id: node} record shape the design code uses.
    // Mock-era fields (children/spec/metrics/...) are stubbed with safe
    // defaults so the design components keep working until each one gets
    // migrated to a real backend representation.
    const NODES: Record<string, any> = {};
    for (const n of inv.data?.nodes ?? []) {
      NODES[n.id] = {
        ...n,
        // Keep the raw inventory in the query cache for guarded writes.
        status: n.currentHealth?.status ?? (n.meta?.maintenance ? "maintenance" :
          n.monitored === false ? "unmonitored" : n.status),
        kind: n.type,
        children: [],
        spec: {},
        metrics: undefined,
        subtitle: undefined,
        warnings: [],
        // `tags` no longer stubbed — it's a real column on inventory.nodes
        // now (Stage 1 of the tags feature). The spread above carries the
        // API value through; an old DB row without the column reads as
        // undefined, and consumers normalize with `?? []`.
        runbooks: [],
        description: "",
      };
    }
    // populate children id lists from parentId (used by NodeDetail child list)
    for (const n of Object.values(NODES) as any[]) {
      if (n.parentId && NODES[n.parentId]) {
        NODES[n.parentId].children.push(n.id);
      }
    }
    const RUNBOOKS: Record<string, any> = {};
    for (const r of rbs.data ?? []) {
      // alias schema fields → lab mockup expectations. New meta fields
      // (tags/runbookRefs/severity/author/template/schema) come through as
      // `r.meta.*` — consumers read them by full path.
      RUNBOOKS[r.id] = {
        ...r,
        state: r.status,
        md: r.markdown,
        updated: r.updatedAt ? String(r.updatedAt).slice(0, 10) : "",
        tags: r.meta?.tags ?? [],
      };
    }
    // Reverse-link: a runbook in its `nodeRefs` is shown on each referenced
    // node's detail panel. Computed here so consumers can read node.runbooks
    // without scanning the runbook list every render.
    for (const r of Object.values(RUNBOOKS) as any[]) {
      for (const nid of (r.nodeRefs ?? []) as string[]) {
        if (NODES[nid]) NODES[nid].runbooks.push(r.id);
      }
    }
    const ALERTS = (als.data ?? []).map(a => {
      const node = a.nodeId && NODES[a.nodeId];
      const matches = node && (!a.nodeUid || node.uid === a.nodeUid);
      const open = a.eventKind === "opened" && !a.closedAt;
      const state = matches && a.checkKey && node.currentHealth?.checks[a.checkKey]?.status;
      return { ...a, open, paused: open && state !== "err",
        active: a.eventKind ? open && state === "err" : a.severity !== "ok",
        target: matches ? a.nodeId : null, since: Date.parse(a.createdAt) };
    });
    const OUTAGES = findOutages(NODES, inv.data?.edges ?? [], ALERTS.filter(a => a.active && a.eventKind) as any[], siblingSort);
    // lab mockup expects [{id, label}] for FAVORITES; legacy mock used string[]
    const FAVORITES = loadFavorites().filter(id => NODES[id]).map((id) => ({
      id,
      label: (NODES[id] as any)?.name ?? id,
    }));

    const getNode = (id: string) => NODES[id];
    const getChildren = (id: string) =>
      Object.values(NODES).filter((n: any) => n.parentId === id);
    const getPath = (id: string) => {
      const path: any[] = [];
      let cur = NODES[id];
      while (cur) {
        path.unshift(cur);
        cur = cur.parentId ? NODES[cur.parentId] : null;
      }
      return path;
    };
    const searchAll = (q: string, only: string[] = []) => {
      const needle = q.trim().toLowerCase();
      if (!needle && !only.length) return [];
      const results: SearchHit[] = [];
      for (const n of Object.values(NODES) as any[]) {
        const tags = (n.tags ?? []) as string[];
        if (!only.every(tag => tags.includes(tag))) continue;
        const nameHit = n.name?.toLowerCase().includes(needle);
        const idHit = n.id.toLowerCase().includes(needle);
        // Tags match by substring against the whole stored string ("env:prod"
        // is matched by "env", "prod", or "env:prod"). The matched tag is
        // forwarded so the result row can highlight which one hit.
        const matchedTag = !needle ? undefined : tags.find((tg) => tg.toLowerCase().includes(needle));
        if (!needle || nameHit || idHit || matchedTag) {
          results.push({
            type: "node",
            id: n.id,
            label: n.name,
            kind: n.kind || n.type,
            status: n.status,
            tags,
            matchedTag,
          });
        }
      }
      if (needle) for (const r of Object.values(RUNBOOKS) as any[]) {
        if (r.title?.toLowerCase().includes(needle) || r.id.toLowerCase().includes(needle)) {
          results.push({
            type: "runbook",
            id: r.id,
            label: r.title,
            category: r.category,
            status: r.status,
          });
        }
      }
      return results;
    };

    const EDGES = inv.data?.edges ?? [];
    const commit = async (plan: TopologyPlan, node?: NodeCreatePayload) => {
      await history.write(
        () => topologyM.mutateAsync({ plan, node }),
        receipt => ({ type: "topology", plan, receipt }),
      );
    };
    return {
      NODES,
      EDGES,
      archivedNodes: inv.data?.archivedNodes ?? [],
      refreshNodes,
      collector: inv.data?.collector,
      RUNBOOKS,
      runbookLoading: rbs.isLoading,
      runbookError: rbs.isError,
      retryRunbooks: () => void rbs.refetch(),
      ALERTS,
      OUTAGES,
      FAVORITES,
      gitStatus: canEdit ? gitQ.data : undefined,
      getNode,
      getChildren,
      getPath,
      searchAll,
      getOverride,
      setOverride,
      createNode: async payload => {
        const parentId = payload.parentId ?? null;
        const siblings = (inv.data?.nodes ?? []).filter(n => n.parentId === parentId).sort(siblingSort);
        await commit({
          kind: "append", id: payload.id, parentId, parentUid: parentId ? current(parentId).uid : null,
          siblings: siblings.map(n => ({ uid: n.uid, order: typeof n.meta.orderIdx === "number" ? n.meta.orderIdx : null })),
        }, payload);
      },
      updateNode: edit,
      bulkUpdate: async items => {
        if (!items.length) return;
        const targets = items.map(item => current(item.id));
        await history.write(
          () => batchM.mutateAsync(items.map(({ patch }, i) => ({ ...identity(targets[i]), patch }))),
          rows => ({
            type: "edit",
            edits: rows.map((row, i) => ({
              ...identity(row), before: inverse(targets[i], items[i].patch), after: items[i].patch,
            })),
          }),
        );
      },
      saveConnection: commit,
      createRunbook: (payload: RunbookCreatePayload) => createRunbookM.mutateAsync(payload),
      updateRunbook: (row: ApiRunbook, patch: RunbookUpdatePayload) => updateRunbookM.mutateAsync({ row, patch }),
      deleteRunbook: (id: string) => deleteRunbookM.mutateAsync(id),
      renameNode: async (id: string, newName: string, opts?: { nextId?: string }) => {
        const name = newName.trim();
        const node = current(id);
        if (!node || !name) return id;
        // With no rekey path and an unchanged name, nothing to do. (With a
        // nextId override we still proceed — the user may want to rekey
        // without renaming.)
        const overrideId = opts?.nextId?.trim();
        if (!overrideId && name === node.name) return id;

        const auto = (node.meta as any)?.idAuto === true;
        if (!auto && !overrideId) {
          // Normal rename — id stays.
          await edit(id, { name });
          return id;
        }

        // Rekey in place. The server rewrites relationships atomically.
        const taken = new Set([...(inv.data?.nodes ?? []), ...(inv.data?.archivedNodes ?? [])].map(n => n.id));
        taken.delete(id);
        const newId = overrideId || uniqueSlug(slugify(name) || id, taken);
        const after = { id: newId, name, ...(auto ? { meta: { idAuto: null } } : {}) };
        await edit(id, after);
        return newId;
      },
      inventoryRead: readState(inv),
      alertsRead: readState(als),
    };
  }, [inv.data, rbs.data, rbs.isError, als.data, rbs.isLoading,
      inv.isPending, inv.isError, inv.isFetching, inv.dataUpdatedAt,
      als.isPending, als.isError, als.isFetching, als.dataUpdatedAt,
      topologyM, updateNodeM, batchM,
      createRunbookM, updateRunbookM, deleteRunbookM]);

  return <DorackCtx.Provider value={value}>{children}</DorackCtx.Provider>;
}

// QueryClientProvider now lives in main.tsx (shared with AuthProvider),
// so this just wires the data context. Must be mounted under that
// provider — AuthGate does so only after authentication.
export function DorackDataProvider({ children }: { children: ReactNode }) {
  return <DataInner>{children}</DataInner>;
}

/** Stands still while a page covers it: new data every few seconds would draw a large map again that nobody sees.
 *  It is up to date again as soon as the page is gone. */
export const Behind = memo(function Behind({ data, children }: { data: DorackData; covered: boolean; children: ReactNode }) {
  return <DorackCtx.Provider value={data}>{children}</DorackCtx.Provider>;
}, (before, after) => before.covered && after.covered);

export function useDorack(): DorackData {
  const ctx = useContext(DorackCtx);
  if (!ctx) throw new Error("useDorack must be inside <DorackDataProvider>");
  return ctx;
}
