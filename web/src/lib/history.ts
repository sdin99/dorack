// One in-memory stack per signed-in tab. Replay goes straight to the guarded
// API, never through the recording path. Failed commands stay on their stack.
import {
  changeTopology, type TopologyPlan, updateBatch, updateNode, writeKey, WriteError,
  type NodeUpdatePayload, type ApiNode,
} from "./data-source/api";
import { customOf, validCustom } from "../../../api/src/lib/custom-software";
import { programApi } from "../../../api/src/lib/program-apis";

type Target = Pick<ApiNode, "id" | "uid" | "editVersion">;
type Edit = Target & { checksRemoved?: boolean; before: NodeUpdatePayload; after: NodeUpdatePayload };
type Op =
  | { type: "edit"; edits: Edit[] }
  | { type: "topology"; plan: TopologyPlan; receipt: string };
type Entry = { op: Op; key?: string };
export type Direction = "undo" | "redo";
type Notice = "conflict" | "failed" | "busy" | null;
const stacks: Record<Direction, Entry[]> = { undo: [], redo: [] };
const listeners = new Set<() => void>();
let busy = false;
let generation = 0;
let notice: Notice = null;
const notify = () => listeners.forEach(fn => fn());

export function identity({ id, uid, editVersion }: ApiNode): Target {
  return { id, uid, editVersion };
}

// meta is a merge patch. Only invert fields touched by the user, and
// explicitly remove keys added by the edit. Never replay collector data.
export function inverse(node: ApiNode, patch: NodeUpdatePayload): NodeUpdatePayload {
  const before = Object.fromEntries(Object.keys(patch).map(k => [k, node[k as keyof ApiNode] ?? null]));
  if (patch.meta) {
    const old = node.meta.manual as Record<string, unknown> | undefined;
    before.meta = Object.fromEntries(Object.entries(patch.meta).map(([k, v]) =>
      [k, k === "manual" && v && typeof v === "object"
        ? Object.fromEntries(Object.keys(v).map(key => [key, old?.[key] ?? null]))
        : node.meta[k] ?? null]));
  }
  return before;
}

export function reversible(patch: NodeUpdatePayload) {
  return Object.keys(patch).every(k => ["tags", "name", "parentId", "position", "id", "meta"].includes(k))
    && Object.keys(patch.meta ?? {}).every(k => ["manual", "orderIdx", "iconKind", "idAuto"].includes(k));
}

type Bag = Record<string, unknown>;
const bag = (value: unknown): Bag =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Bag : {};

// Never store a probe in the stack. A removed monitor can supply the
// address for the inactive form, without credentials or check policy.
const addressKeys = ["type", "host", "port", "database", "url", "expect", "node", "namespace"];
function address(value: unknown) {
  const p = bag(value);
  if (!programApi(p.type) && !["tcp", "http", "mcp", "postgresql", "proxmox", "k8s", "system"].includes(String(p.type))) return;
  if (/[@/\\\s?#]/.test(String(p.host ?? "")) || String(p.database ?? "").includes("://")) return;
  if (p.url) {
    try {
      const url = new URL(String(p.url));
      if (url.username || url.password || url.search || url.hash || !["http:", "https:"].includes(url.protocol)) return;
    } catch { return; }
  }
  return Object.fromEntries(Object.entries(p).filter(([key, v]) => addressKeys.includes(key) &&
    (typeof v === "string" || typeof v === "number" ||
      (key === "expect" && Array.isArray(v) && v.every(Number.isInteger)))));
}

// Reject unfamiliar profiles instead of partially overwriting their contents.
function supported(profile: unknown): boolean {
  if (profile == null) return true;
  if (typeof profile !== "object" || Array.isArray(profile)) return false;
  const { memo, edgeIds, fieldModes, endpoint, custom, ...extra } = bag(profile);
  if (custom != null && !validCustom(custom)) return false;
  if (fieldModes != null && (typeof fieldModes !== "object" || Array.isArray(fieldModes))) return false;
  return !Object.keys(extra).length && (memo == null || typeof memo === "string") &&
    (edgeIds == null || (Array.isArray(edgeIds) && edgeIds.every(id => typeof id === "string"))) &&
    Object.values(bag(fieldModes)).every(mode => typeof mode === "string" && ["auto", "manual", "unset"].includes(mode)) &&
    (endpoint == null || (!!address(endpoint) && Object.entries(bag(endpoint)).every(([key, value]) =>
      addressKeys.includes(key) ? typeof value === "string" || typeof value === "number" ||
        (key === "expect" && Array.isArray(value) && value.every(Number.isInteger))
        : ["intervalMs", "failureThreshold", "timeoutMs", "freshnessMultiplier"].includes(key) && typeof value === "number")));
}

// The confirmation and the recorder must agree on which removals are safe.
export function removalHint(node: ApiNode, ids: string[]) {
  const profiles = bag(node.meta.softwareSettings), probes = bag(node.meta.softwareProbes);
  if (ids.some(id => !supported(profiles[id]) || (probes[id] && !address(probes[id])))) return "history.unsupported";
  return ids.some(id => probes[id]) ? "history.off" : "history.recover";
}

export function settingsHint(node: ApiNode, patch: NodeUpdatePayload, id: string) {
  if (patch.meta?.softwareProbes) return "history.operational";
  if (!supported(bag(node.meta.softwareSettings)[id]) || !supported(bag(patch.meta?.softwareSettings)[id])) {
    return "history.unsupported";
  }
}

export function recordEdit(node: ApiNode, row: ApiNode, patch: NodeUpdatePayload): Op | undefined {
  if (!row.uid || !row.editVersion || row.uid !== node.uid) return;
  const { type, meta = {}, ...rest } = patch;
  const { softwareSettings, software, ...fields } = meta;
  // Explicit monitor edits (including mixed saves) are operational changes.
  if (!reversible({ ...rest, meta: fields })) return;
  const after: NodeUpdatePayload = { ...rest, ...(type ? { type } : {}) };
  if (patch.meta) after.meta = { ...fields, ...("software" in meta ? { software } : {}) };
  const before = inverse(node, after);
  let checksRemoved = false;
  if ("software" in meta || softwareSettings) {
    const old = bag(node.meta.softwareSettings), saved = bag(row.meta.softwareSettings);
    const probes = bag(node.meta.softwareProbes), live = bag(row.meta.softwareProbes);
    // The server prunes unregistered profiles even when the PATCH omitted them.
    const ids = new Set(Object.keys(bag(softwareSettings)));
    for (const id of Object.keys(old)) if (!(id in saved)) ids.add(id);
    for (const id of Object.keys(probes)) if (!(id in live)) ids.add(id);
    const previous = new Map<string, unknown>(), next = new Map<string, unknown>();
    for (const id of ids) {
      if (!supported(old[id]) || !supported(saved[id])) return;
      let profile = old[id] ?? null;
      if (probes[id] && !live[id]) {
        checksRemoved = true;
        const endpoint = address(probes[id]);
        if (!endpoint) return;
        profile = { ...bag(profile), endpoint };
      }
      previous.set(id, profile);
      next.set(id, saved[id] ?? null);
    }
    if (ids.size) {
      before.meta!.softwareSettings = Object.fromEntries(previous);
      after.meta!.softwareSettings = Object.fromEntries(next);
    }
  }
  return { type: "edit", edits: [{ ...identity(row), before, after, checksRemoved }] };
}

function programs(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value]).filter(id => typeof id === "string");
}

// Only display identifiers and action types. No memo, manual value or address.
function describe(op: Op, direction: Direction) {
  const undo = direction === "undo";
  if (op.type === "topology") {
    const p = op.plan;
    if (p.kind === "append") return { kind: "add", targets: [p.id] };
    return {
      kind: !p.before ? "link" : !p.after ? "unlink" : "connection",
      targets: [...new Set([p.sourceId, p.targetId, ...(p.next ? [p.next.sourceId, p.next.targetId] : [])])],
      software: [...new Set([...Object.keys(p.bindings), ...Object.keys(p.next?.software ?? {})])],
    };
  }
  const { before, after, checksRemoved } = op.edits[0];
  const old = programs(before.meta?.software), next = programs(after.meta?.software);
  const removed = old.filter(id => !next.includes(id));
  const added = next.filter(id => !old.includes(id));
  const kind = after.type ? "type" : removed.length ? "remove" : added.length ? "register" :
    after.meta?.softwareSettings ? "settings" : after.name || after.id ? "rename" :
    after.tags ? "tags" : after.meta && "iconKind" in after.meta ? "icon" :
    after.meta?.manual ? "fields" : "move";
  return {
    kind, targets: op.edits.map(e => e.id),
    software: (removed.length ? removed : added.length ? added : Object.keys(bag(after.meta?.softwareSettings)))
      .map(id => customOf((removed.length ? before : after).meta, id)?.name ?? id),
    destination: (undo ? before : after).type, checksOff: undo && checksRemoved,
  };
}

async function replay(op: Op, direction: Direction, key: string): Promise<Op> {
  const undo = direction === "undo";
  if (op.type === "topology") {
    const receipt = await changeTopology(op.plan, undefined, op.receipt, key);
    return { ...op, receipt };
  }
  const items = op.edits.map(({ id, uid, editVersion, before, after }) => ({
    id, uid, editVersion, patch: undo ? before : after,
  }));
  const rows = items.length === 1
    ? [await updateNode(items[0].id, items[0].patch, items[0], key)]
    : await updateBatch(items, key);
  return { type: "edit", edits: op.edits.map((edit, i) => ({ ...edit, ...identity(rows[i]) })) };
}

function failure(e: unknown) {
  notice = e instanceof WriteError && ([404, 409, 412].includes(e.status) ||
    (e.status === 400 && e.message.includes("edgeIds"))) ? "conflict" : "failed";
}

export const history = {
  clear() {
    generation++;
    stacks.undo.length = stacks.redo.length = 0;
    notice = null;
    notify();
  },
  preview(direction: Direction) {
    const entry = stacks[direction].at(-1);
    return entry && describe(entry.op, direction);
  },
  state: () => ({ undo: !busy && !!stacks.undo.length, redo: !busy && !!stacks.redo.length, notice }),
  dismiss() { notice = null; notify(); },
  subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; },

  async write<T>(save: () => Promise<T>, record: (value: T) => Op | undefined): Promise<T> {
    if (busy) {
      notice = "busy";
      notify();
      throw new Error("Node write in progress");
    }
    const epoch = generation;
    busy = true;
    notice = null;
    notify();
    try {
      const value = await save();
      if (epoch === generation) {
        const op = record(value);
        stacks.redo.length = 0;
        if (op) {
          stacks.undo.push({ op });
          if (stacks.undo.length > 100) stacks.undo.shift();
        }
      }
      return value;
    } catch (e) {
      if (epoch === generation) failure(e);
      throw e;
    } finally { busy = false; notify(); }
  },

  async run(direction: Direction, refresh: () => Promise<unknown>) {
    const from = stacks[direction];
    const entry = from.at(-1);
    if (!entry || busy) return;
    const epoch = generation;
    busy = true;
    notice = null;
    notify();
    try {
      // Retain this key even if both attempts lose their responses.
      const next = await replay(entry.op, direction, entry.key ??= writeKey());
      if (epoch !== generation) return;
      from.pop();
      stacks[direction === "undo" ? "redo" : "undo"].push({ op: next });
      return { previous: entry.op, current: next };
    } catch (e) {
      if (epoch === generation) failure(e);
    } finally {
      try { await refresh(); } catch { if (epoch === generation) notice ??= "failed"; }
      busy = false;
      notify();
    }
  },
};
