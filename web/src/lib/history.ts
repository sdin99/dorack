// One in-memory stack per signed-in tab. Replay goes straight to the guarded
// API, never through the recording path. Failed commands stay on their stack.
import {
  changeArchive, deleteNode, updateBatch, updateNode, writeKey, WriteError,
  type NodeUpdatePayload, type ApiNode,
} from "./data-source/api";

type Target = Pick<ApiNode, "id" | "uid" | "editVersion">;
type Edit = Target & { before: NodeUpdatePayload; after: NodeUpdatePayload };
type Op =
  | { type: "edit"; edits: Edit[] }
  | ({ type: "create"; archivedAt?: string } & Target);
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

async function replay(op: Op, direction: Direction, key: string): Promise<Op> {
  const undo = direction === "undo";
  if (op.type === "create") {
    if (undo) {
      const { archivedAt } = await deleteNode(op.id, op, key);
      return { ...op, archivedAt };
    }
    if (!op.archivedAt) throw new Error("Missing archive identity");
    const result = await changeArchive("restore", { id: op.id, uid: op.uid, archivedAt: op.archivedAt }, key);
    if (!result.editVersion) throw new Error("Missing restored version");
    return { ...op, archivedAt: undefined, editVersion: result.editVersion };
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
  notice = e instanceof WriteError && [404, 409, 412].includes(e.status) ? "conflict" : "failed";
}

export const history = {
  clear() {
    generation++;
    stacks.undo.length = stacks.redo.length = 0;
    notice = null;
    notify();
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
