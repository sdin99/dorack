// What the record of activity says about nodes, connections and runbooks.
import { inArray } from "drizzle-orm";
import type { Context } from "hono";
import { nodes } from "../db/schema.js";
import { note, type Note } from "./activity.js";
import type { Tx } from "./software-links.js";

const META: Record<string, string> = { probe: "check", softwareProbes: "check", probeSkipped: "check", maintenance: "check", software: "software", softwareSettings: "software", iconKind: "type" };
/** Where a card is on the map is no change that anybody looks for. */
const LEFT_OUT = new Set(["position", "orderIdx", "observed", "idAuto", "updatedAt"]);
const FIELDS: Record<string, string> = { parentId: "place", parent: "place", id: "id", name: "name", type: "type", tags: "tags", ip: "address" };

/** The parts of a node that a change is about, by the words of the screen. */
export function nodeFields(patch: object) {
  const { meta, ...rest } = patch as { meta?: object }, fields = new Set<string>();
  const add = (keys: object, words: Record<string, string>) => { for (const key of Object.keys(keys)) if (!LEFT_OUT.has(key)) fields.add(words[key] ?? "details"); };
  add(rest, FIELDS);
  const { manual, ...more } = (meta ?? {}) as Record<string, unknown>;
  add(more, META);
  add((manual ?? {}) as object, { ip: "address" });
  return [...fields];
}

export function noteNodes(c: Context, action: Note["action"], names: string[], fields?: string[], via?: string) {
  if (names.length) note(c, action, names.length === 1 ? names[0] : null, { ...(names.length > 1 && { count: names.length }), ...(fields?.length && { fields }) }, via);
}

/** "web-01 → db-01", as a connection is shown everywhere. */
export async function noteEdge(c: Context, tx: Tx, action: Note["action"], edge: { sourceId: string; targetId: string }) {
  const rows = await tx.select({ id: nodes.id, name: nodes.name }).from(nodes).where(inArray(nodes.id, [edge.sourceId, edge.targetId]));
  const name = (id: string) => rows.find(row => row.id === id)?.name ?? id;
  note(c, action, `${name(edge.sourceId)} → ${name(edge.targetId)}`);
}
