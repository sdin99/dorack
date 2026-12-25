// Channels that get messages about outages. An address is a secret: it can be
// replaced, but never read back.

import { randomUUID } from "node:crypto";
import { asc, count, eq } from "drizzle-orm";
import { Hono } from "hono";
import { db } from "../db/index.js";
import { channels, notifySettings } from "../db/schema.js";
import { env } from "../lib/env.js";
import { rateLimit } from "../lib/ratelimit.js";
import { discordWebhook } from "../notify/discord.js";
import { testNotice, type Lang } from "../notify/message.js";
import { deliver, healthy, isFailing, isFinal, openAddress, readBaseUrl, sealAddress } from "../notify/runtime.js";

export const notificationsRoutes = new Hono();
notificationsRoutes.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});
const id = "{[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}}";
const MAX_CHANNELS = 20;

const view = (row: typeof channels.$inferSelect) => ({
  id: row.id, kind: row.kind, name: row.name, tags: row.tags, lang: row.lang, lastSentAt: row.lastSentAt,
  failing: isFailing(row) ? { error: row.error, since: row.failingSince, stopped: isFinal(row.error) } : null,
});

type Input = { kind?: unknown; name?: unknown; address?: unknown; tags?: unknown; lang?: unknown; id?: unknown };
const isLang = (value: unknown): value is Lang => value === "ko" || value === "en";

function settingsOf({ kind, name, tags, lang }: Input) {
  if (kind !== "discord") return "kind";
  if (typeof name !== "string" || !name.trim() || name.trim().length > 60 || /[\u0000-\u001f\u007f]/.test(name)) return "name";
  if (!isLang(lang)) return "lang";
  if (tags !== null && !(Array.isArray(tags) && tags.length > 0 && tags.length <= 50
    && tags.every(tag => typeof tag === "string" && tag.length > 0 && tag.length <= 128))) return "tags";
  return { kind: "discord" as const, name: name.trim(), lang, tags: tags && [...new Set(tags as string[])] };
}

notificationsRoutes.get("/", async c => {
  const rows = await db.select().from(channels).orderBy(asc(channels.createdAt), asc(channels.id));
  return c.json({ channels: rows.map(view), baseUrl: await readBaseUrl(), available: env.AUTH_SECRET_SET });
});

notificationsRoutes.post("/", async c => {
  if (!env.AUTH_SECRET_SET) return c.json({ error: "secret" }, 409);
  const input = await c.req.json<Input>().catch(() => ({} as Input));
  const settings = settingsOf(input), address = discordWebhook(input.address);
  if (typeof settings === "string") return c.json({ error: settings }, 400);
  if (!address) return c.json({ error: "address" }, 400);
  const [{ value }] = await db.select({ value: count() }).from(channels);
  if (value >= MAX_CHANNELS) return c.json({ error: "many" }, 409);
  const made = randomUUID();
  const [row] = await db.insert(channels).values({ id: made, ...settings, secret: sealAddress(made, address) }).returning();
  return c.json(view(row), 201);
});

notificationsRoutes.patch(`/:id${id}`, async c => {
  const input = await c.req.json<Input>().catch(() => ({} as Input));
  const settings = settingsOf(input);
  if (typeof settings === "string") return c.json({ error: settings }, 400);
  const address = input.address === undefined ? undefined : discordWebhook(input.address);
  if (address === null) return c.json({ error: "address" }, 400);
  if (address && !env.AUTH_SECRET_SET) return c.json({ error: "secret" }, 409);
  const { kind: _, ...change } = settings;
  const [row] = await db.update(channels).set({ ...change,
    ...(address ? { secret: sealAddress(c.req.param("id"), address), ...healthy } : {}) })
    .where(eq(channels.id, c.req.param("id"))).returning();
  return row ? c.json(view(row)) : c.json({ error: "missing" }, 404);
});

notificationsRoutes.delete(`/:id${id}`, async c => {
  const [row] = await db.delete(channels).where(eq(channels.id, c.req.param("id"))).returning({ id: channels.id });
  return row ? c.json({ ok: true }) : c.json({ error: "missing" }, 404);
});

// With an address that is not saved yet, or with the one of a saved channel.
notificationsRoutes.post("/test", async c => {
  const input = await c.req.json<Input>().catch(() => ({} as Input));
  if (input.kind !== "discord" || !isLang(input.lang)) return c.json({ error: "kind" }, 400);
  let address = input.address === undefined ? null : discordWebhook(input.address);
  if (input.address !== undefined && !address) return c.json({ error: "address" }, 400);
  const saved = input.address === undefined && typeof input.id === "string" && /^[0-9a-f-]{36}$/.test(input.id)
    ? (await db.select().from(channels).where(eq(channels.id, input.id)))[0] : undefined;
  if (input.address === undefined && !saved) return c.json({ error: "missing" }, 404);
  if (!rateLimit("notify-test", { windowMs: 60_000, max: 10 })) return c.json({ error: "limited" }, 429);
  if (saved) address = openAddress(saved);
  const { sent } = await deliver(address, [testNotice(input.lang)], input.lang);
  if (!sent.ok) return c.json({ error: sent.error }, 502);
  // It works, so stop waiting with what is left to send.
  if (saved) await db.update(channels).set(healthy).where(eq(channels.id, saved.id));
  return c.json({ ok: true });
});

notificationsRoutes.patch("/settings", async c => {
  const { baseUrl } = await c.req.json<{ baseUrl?: unknown }>().catch(() => ({ baseUrl: undefined }));
  const address = baseUrl === null ? null : webAddress(baseUrl);
  if (address === undefined) return c.json({ error: "baseUrl" }, 400);
  await db.insert(notifySettings).values({ id: 1, baseUrl: address }).onConflictDoUpdate({ target: notifySettings.id, set: { baseUrl: address } });
  return c.json({ baseUrl: address });
});

// Dorack itself lives at the root of its address.
function webAddress(value: unknown) {
  if (typeof value !== "string" || value.length > 300) return;
  try {
    const url = new URL(value.trim());
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash) return url.origin;
  } catch { /* not an address */ }
}
