// The record of what people did. A route says it with note(), and it is kept
// once the answer says that it worked. It names things and never their values,
// because one of those may be a secret.
import type { Context, MiddlewareHandler } from "hono";
import { and, desc, eq, like, lt, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { activity, type ActivityDetail } from "../db/schema.js";

/** What it belongs to, to look for it by. */
export const GROUPS = ["account", "node", "book", "watch", "settings", "user"] as const;
export type Group = typeof GROUPS[number];
export type Note = { action: `${Group}.${string}`; target?: string | null; detail?: ActivityDetail; via?: string };
type Who = { id: string; username: string };

const PAGE = 100, YEAR = "1 year";
const short = (text: string | null | undefined, most: number) => text ? text.slice(0, most) : null;

export function note(c: Context, action: Note["action"], target?: string | null, detail?: ActivityDetail, via?: string) {
  c.set("notes", [...c.get("notes") ?? [], { action, target, detail, via }]);
}

/** It never stops what it tells about. That has happened already. */
export async function record(who: Who, notes: Note[]) {
  if (!notes.length) return;
  await db.insert(activity).values(notes.map(one => ({ userId: who.id, who: who.username, via: one.via ?? null, action: one.action,
    target: short(one.target, 200), detail: one.detail ?? null }))).catch(() => console.warn("[activity] something could not be recorded"));
}

export const keepActivity: MiddlewareHandler = async (c, next) => {
  await next();
  const notes = c.get("notes");
  if (notes?.length && c.res.ok) await record(c.get("user"), notes);
};

export const pruneActivity = () => db.delete(activity).where(lt(activity.at, sql`now() - ${YEAR}::interval`));

export async function readActivity({ user, group, before }: { user?: string; group?: Group; before?: number }) {
  const rows = await db.select().from(activity).where(and(user ? eq(activity.userId, user) : undefined,
    group ? like(activity.action, group + ".%") : undefined, before ? lt(activity.position, before) : undefined))
    .orderBy(desc(activity.position)).limit(PAGE + 1);
  return { rows: rows.slice(0, PAGE), more: rows.length > PAGE };
}
/** Everybody who is in it, also those who have no account any more. */
export const peopleInActivity = () => db.selectDistinctOn([activity.userId], { id: activity.userId, name: activity.who })
  .from(activity).orderBy(activity.userId, desc(activity.position));
