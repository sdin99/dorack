// What the record of activity says when an AI did something, or a person let it.
import { sql } from "drizzle-orm";
import { db } from "../db/index.js";
import type { Note } from "../lib/activity.js";
import { clientLabel, linkFrom } from "../lib/client-label.js";
import { nodeFields } from "../lib/node-notes.js";
import type { Row } from "./changes.js";
import type { Kind } from "./rules.js";

const ACTIONS: Record<Kind, Note["action"]> = { create: "node.add", edit: "node.edit", delete: "node.archive", install: "node.agent-code" };
/** One entry for each kind of change, however many nodes it is about. */
export function notesOf(rows: Pick<Row, "kind" | "name" | "change">[], via: string): Note[] {
  return (Object.keys(ACTIONS) as Kind[]).flatMap(kind => {
    const these = rows.filter(row => row.kind === kind), fields = kind === "edit" ? [...new Set(these.flatMap(row => nodeFields(row.change)))] : [];
    return these.length ? [{ action: ACTIONS[kind], via, target: these.length === 1 ? these[0].name : null,
      detail: { ...(these.length > 1 && { count: these.length }), ...(fields.length && { fields }) } }] : [];
  });
}

export async function appOf(connection: string) {
  const [row] = await db.execute<{ uri: string }>(sql`SELECT ${linkFrom} AS uri FROM auth.ai_links l WHERE l.connection_id=${connection}`);
  return row ? clientLabel(row.uri) : null;
}
type Named = Pick<Row, "kind" | "name" | "change"> & { uri: string };
/** The ones a person has just approved, by app. */
export async function approvedNotes(ids: string[]) {
  if (!ids.length) return [];
  const rows = await db.execute<Named>(sql`SELECT a.kind, a.name, a.change, ${linkFrom} AS uri FROM inventory.ai_changes a JOIN auth.ai_links l ON l.connection_id=a.connection_id
    WHERE a.id IN (${sql.join(ids.map(id => sql`${id}::uuid`), sql`, `)}) ORDER BY a.position`);
  return [...new Set(rows.map(row => row.uri))].flatMap(uri => notesOf(rows.filter(row => row.uri === uri), clientLabel(uri)));
}
/** What belonged to the request that was undone. */
export async function undoneNote(change: string, via: string): Promise<Note> {
  const rows = await db.execute<{ name: string }>(sql`SELECT a.name FROM inventory.ai_changes a JOIN inventory.ai_changes one ON one.id=${change} AND one.connection_id=a.connection_id
    AND one.request_hash=a.request_hash WHERE a.state='reverted' ORDER BY a.position`);
  return { action: "node.undo", via, target: rows.length === 1 ? rows[0].name : null, detail: rows.length > 1 ? { count: rows.length } : undefined };
}
export async function bookNote(change: string, decision: unknown, via: string): Promise<Note[]> {
  const [row] = await db.execute<{ kind: "create" | "edit"; title: string }>(sql`SELECT kind, title FROM docs.ai_changes WHERE id=${change}`);
  if (!row || decision === "reject") return [];
  return [{ action: decision === "undo" ? "book.undo" : row.kind === "create" ? "book.add" : "book.edit", target: row.title, via }];
}
