// Channels that get messages about outages. A webhook address, a token, a password
// or the value of a header is a secret: it can be replaced, but never read back.

import { randomUUID } from "node:crypto";
import { asc, count, eq } from "drizzle-orm";
import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { cannotUpdateDorack, dorackUpdateView, startDorackUpdate } from "../agents/dorack.js";
import { db } from "../db/index.js";
import { channels, notifySettings } from "../db/schema.js";
import { note } from "../lib/activity.js";
import { clearSessionCookie, SESSION_COOKIE } from "../lib/cookie.js";
import { env } from "../lib/env.js";
import { rateLimit } from "../lib/ratelimit.js";
import { confirmByCode, twoFactorOf } from "../lib/two-factor.js";
import { discordWebhook } from "../notify/discord.js";
import { isLang, langOf } from "../lib/languages.js";
import { testNotice } from "../notify/message.js";
import { mailAccount, mailPlace, readPlace, type MailAccount } from "../notify/mail.js";
import { pulseAddress, pulseView, savePulse } from "../notify/pulse.js";
import { sendPulse } from "../notify/signal.js";
import { deliver, healthy, isFailing, isFinal, openAccount, openAddress, readBaseUrl, saveAccount, sealAddress } from "../notify/runtime.js";
import { accessToken, readNtfy, topicName } from "../notify/ntfy.js";
import { canGet, GETS, getsOf, isKind, isReport, webAddress, type Gets, type Kind } from "../notify/send.js";
import { slackWebhook } from "../notify/slack.js";
import { teamsWebhook } from "../notify/teams.js";
import { botToken, chatId, chatOf, findChat, readBot, readChat, readTarget } from "../notify/telegram.js";
import { overlayOf } from "../notify/overlay.js";
import { checkVersion, lookNow, ownVersion, switchVersionCheck, versionView } from "../notify/version.js";
import { headerName, headerValue, readWebhook, webhookUrl } from "../notify/webhook.js";
import type { Tx } from "../lib/software-links.js";
import { adoptZone, reportSettings, reportsSoon } from "../usage/reports.js";

export const notificationsRoutes = new Hono();
notificationsRoutes.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});
const id = "{[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}}";
const MAX_CHANNELS = 20;
const started = new Date(Date.now() - process.uptime() * 1000);

type Row = typeof channels.$inferSelect;
const targetOf = (row: Row) => readTarget(openAddress(row) ?? "");
/** What the settings may show of a place. */
function placeOf(row: Row) {
  if (row.kind === "telegram") return { chat: targetOf(row)?.chat ?? null };
  if (row.kind === "ntfy") {
    const saved = readNtfy(openAddress(row) ?? "");
    return { ntfy: saved && { server: saved.server, topic: saved.topic, signedIn: !!saved.token } };
  }
  if (row.kind === "mail") return { mail: readPlace(openAddress(row) ?? "") };
  if (row.kind === "webhook") {
    const saved = readWebhook(openAddress(row) ?? "");
    return { webhook: saved && { host: new URL(saved.url).host, header: saved.header?.name ?? null } };
  }
  return {};
}
function failingOf(row: Row) {
  // Nothing has gone there since this version runs.
  if (!isKind(row.kind)) return { error: "unsupported", since: started, stopped: true };
  return isFailing(row) ? { error: row.error, since: row.failingSince, stopped: isFinal(row.error) } : null;
}
const view = (row: Row) => ({
  id: row.id, kind: row.kind, name: row.name, tags: row.tags, lang: langOf(row.lang), lastSentAt: row.lastSentAt, gets: getsOf(row),
  ...placeOf(row),
  failing: failingOf(row),
});

function accountView(account: MailAccount | null) {
  if (!account) return null;
  if ("tenant" in account) {
    const { clientSecret, ...shown } = account;
    return shown;
  }
  const { address, host, port, security, login } = account;
  return { address, host, port, security, user: login?.user ?? null };
}

type Input = Partial<Record<"kind" | "name" | "address" | "token" | "chat" | "server" | "topic" | "header" | "to" | "zone" | "account" | "tags" | "lang" | "gets" | "id", unknown>>;
const parts = { discord: ["address"], telegram: ["token", "chat"], slack: ["address"], teams: ["address"], ntfy: ["server", "topic", "token"], mail: ["to", "zone", "account"], webhook: ["address", "header"] } satisfies Record<Kind, (keyof Input)[]>;

function settingsOf({ kind, name, tags, lang, gets }: Input) {
  if (!isKind(kind)) return "kind";
  if (typeof name !== "string" || !name.trim() || name.trim().length > 60 || /[\u0000-\u001f\u007f]/.test(name)) return "name";
  if (!isLang(lang)) return "lang";
  if (tags !== null && !(Array.isArray(tags) && tags.length > 0 && tags.length <= 50
    && tags.every(tag => typeof tag === "string" && tag.length > 0 && tag.length <= 128))) return "tags";
  if (gets !== undefined && !(Array.isArray(gets) && gets.length > 0 && gets.every(one => GETS.includes(one) && canGet(kind, one)))) return "gets";
  const wanted = gets === undefined ? undefined : GETS.filter(one => (gets as Gets[]).includes(one));
  return { kind, name: name.trim(), lang, tags: tags && [...new Set(tags as string[])], ...(wanted && { gets: wanted.join() === "alerts" ? null : wanted }) };
}
/** Somebody waits for a report now, so the time zone it needs is the one of the mail. */
async function expectReports(tx: Tx, row: Row) {
  const zone = getsOf(row).some(isReport) && readPlace(openAddress(row) ?? "")?.zone;
  if (!zone) return;
  await adoptZone(tx, zone);
  reportsSoon();
}

const gives = (input: Input) => isKind(input.kind) && parts[input.kind].some(part => input[part] !== undefined);

/** What is sealed for a channel, or what is wrong with it. A part that is left out stays as it is saved. */
function secretOf(input: Input, saved?: Row): { secret: string } | "address" | "workflow" | "retired" | "token" | "chat" | "host" | "topic" | "access" | "url" | "header" | "to" | "zone" | "again" {
  if (input.kind === "discord") {
    const secret = discordWebhook(input.address);
    return secret ? { secret } : "address";
  }
  if (input.kind === "slack" || input.kind === "teams") {
    const found = (input.kind === "slack" ? slackWebhook : teamsWebhook)(input.address);
    return typeof found === "string" ? found : { secret: found.url };
  }
  // A saved token or header belongs to the server it was typed for. It must not
  // go to another one just because the address was changed.
  if (input.kind === "ntfy") {
    const old = saved && readNtfy(openAddress(saved) ?? "");
    const server = input.server === undefined ? old?.server : webAddress(input.server), topic = input.topic === undefined ? old?.topic : topicName(input.topic);
    if (!server) return "host";
    if (!topic) return "topic";
    if (input.token === undefined && old?.token && old.server !== server) return "again";
    const token = input.token === undefined ? old?.token : input.token === null ? undefined : accessToken(input.token);
    return token === null ? "access" : { secret: JSON.stringify({ server, topic, token }) };
  }
  if (input.kind === "mail") {
    const place = mailPlace({ ...(saved && readPlace(openAddress(saved) ?? "")), ...(input.to === undefined ? {} : { to: input.to }), ...(input.zone === undefined ? {} : { zone: input.zone }) });
    return typeof place === "string" ? place : { secret: JSON.stringify(place) };
  }
  if (input.kind === "webhook") {
    const old = saved && readWebhook(openAddress(saved) ?? "");
    const url = input.address === undefined ? old?.url : webhookUrl(input.address);
    if (!url) return "url";
    if (input.header === null) return { secret: JSON.stringify({ url }) };
    const given = input.header as { name?: unknown; value?: unknown } | undefined;
    if (given?.value === undefined) {
      if (!given && !old?.header) return { secret: JSON.stringify({ url }) };
      if (!old?.header) return "header";
      if (new URL(old.url).origin !== new URL(url).origin) return "again";
    }
    const name = given ? headerName(given.name) : old!.header!.name, value = given?.value === undefined ? old!.header!.value : headerValue(given.value);
    return name && value ? { secret: JSON.stringify({ url, header: { name, value } }) } : "header";
  }
  const old = saved && targetOf(saved);
  const token = input.token === undefined ? old?.token : botToken(input.token), chat = input.chat === undefined ? old?.chat : chatOf(input.chat);
  return !token ? "token" : !chat ? "chat" : { secret: JSON.stringify({ token, chat }) };
}

/** The account to send mail with, unless it is the saved one, or what is wrong with it. */
async function accountOf({ kind, account }: Input): Promise<{ account?: MailAccount } | "account" | "again" | "againApp" | Extract<ReturnType<typeof mailAccount>, string>> {
  if (kind !== "mail") return {};
  const old = await openAccount();
  if (account === undefined) return old ? {} : "account";
  const given = (account ?? {}) as Record<string, unknown>;
  // What is saved belongs to the app, or to the server and the user, that it was typed for.
  if (given.tenant !== undefined) {
    const app = old && "tenant" in old && given.clientSecret === undefined ? old : null;
    const next = mailAccount(app ? { ...given, clientSecret: app.clientSecret } : given);
    return typeof next === "string" ? next : app && "tenant" in next && (next.tenant !== app.tenant || next.client !== app.client) ? "againApp" : { account: next };
  }
  const box = old && !("tenant" in old) && old.login && given.password === undefined ? old : null;
  const next = mailAccount(box ? { ...given, password: box.login!.password } : given);
  if (typeof next === "string") return next;
  return box && !("tenant" in next) && ((["host", "port", "security"] as const).some(part => next[part] !== box[part]) || next.login!.user !== box.login!.user) ? "again" : { account: next };
}

const readSettings = async () => (await db.select().from(notifySettings))[0];
async function savedAs(id: unknown): Promise<Row | undefined> {
  return typeof id === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)
    ? (await db.select().from(channels).where(eq(channels.id, id)))[0] : undefined;
}

notificationsRoutes.get("/", async c => {
  const rows = await db.select().from(channels).orderBy(asc(channels.createdAt), asc(channels.id));
  const { on, hour } = await reportSettings(), settings = await readSettings();
  return c.json({ channels: rows.map(view), baseUrl: await readBaseUrl(), mail: accountView(await openAccount()), reports: { on, hour }, available: env.AUTH_SECRET_SET,
    pulse: pulseView(settings), version: versionView(settings) });
});

notificationsRoutes.post("/", async c => {
  if (!env.AUTH_SECRET_SET) return c.json({ error: "secret" }, 409);
  const input = await c.req.json<Input>().catch(() => ({} as Input));
  const settings = settingsOf(input);
  if (typeof settings === "string") return c.json({ error: settings }, 400);
  const sender = await accountOf(input), place = secretOf(input);
  if (typeof sender === "string") return c.json({ error: sender }, 400);
  if (typeof place === "string") return c.json({ error: place }, 400);
  const [{ value }] = await db.select({ value: count() }).from(channels);
  if (value >= MAX_CHANNELS) return c.json({ error: "many" }, 409);
  const made = randomUUID();
  const row = await db.transaction(async tx => {
    if (sender.account) await saveAccount(tx, sender.account);
    const [row] = await tx.insert(channels).values({ id: made, ...settings, secret: sealAddress(made, place.secret) }).returning();
    await expectReports(tx, row);
    return row;
  });
  note(c, "settings.channel-add", row.name);
  return c.json(view(row), 201);
});

notificationsRoutes.patch(`/:id${id}`, async c => {
  const input = await c.req.json<Input>().catch(() => ({} as Input));
  const settings = settingsOf(input);
  if (typeof settings === "string") return c.json({ error: settings }, 400);
  const saved = await savedAs(c.req.param("id"));
  if (!saved) return c.json({ error: "missing" }, 404);
  // Another messenger is another channel.
  if (saved.kind !== settings.kind) return c.json({ error: "kind" }, 400);
  const sender = await accountOf(input), place = gives(input) ? secretOf(input, saved) : undefined;
  if (typeof sender === "string") return c.json({ error: sender }, 400);
  if (typeof place === "string") return c.json({ error: place }, 400);
  if (place && !env.AUTH_SECRET_SET) return c.json({ error: "secret" }, 409);
  const row = await db.transaction(async tx => {
    if (sender.account) await saveAccount(tx, sender.account);
    const [row] = await tx.update(channels).set({ ...settings, ...(place ? { secret: sealAddress(saved.id, place.secret), ...healthy } : {}) })
      .where(eq(channels.id, saved.id)).returning();
    if (row) await expectReports(tx, row);
    return row as Row | undefined;
  });
  if (row) note(c, "settings.channel-edit", row.name);
  return row ? c.json(view(row)) : c.json({ error: "missing" }, 404);
});

notificationsRoutes.delete(`/:id${id}`, async c => {
  const row = await db.transaction(async tx => {
    const [gone] = await tx.delete(channels).where(eq(channels.id, c.req.param("id"))).returning({ kind: channels.kind, name: channels.name });
    // Nobody keeps a password for nothing.
    if (gone?.kind === "mail" && !(await tx.select({ id: channels.id }).from(channels).where(eq(channels.kind, "mail")).limit(1)).length) await saveAccount(tx, null);
    return gone;
  });
  if (row) note(c, "settings.channel-delete", row.name);
  return row ? c.json({ ok: true }) : c.json({ error: "missing" }, 404);
});

// With a place that is not saved yet, or with the one of a saved channel.
notificationsRoutes.post("/test", async c => {
  const input = await c.req.json<Input>().catch(() => ({} as Input));
  if (!isKind(input.kind) || !isLang(input.lang)) return c.json({ error: "kind" }, 400);
  const saved = await savedAs(input.id), fresh = gives(input);
  if (saved && saved.kind !== input.kind) return c.json({ error: "kind" }, 400);
  if (!saved && !fresh) return c.json({ error: "missing" }, 404);
  const sender = await accountOf(input), place = fresh ? secretOf(input, saved) : { secret: openAddress(saved!) };
  if (typeof sender === "string") return c.json({ error: sender }, 400);
  if (typeof place === "string") return c.json({ error: place }, 400);
  if (!rateLimit("notify-test", { windowMs: 60_000, max: 10 })) return c.json({ error: "limited" }, 429);
  const name = typeof input.name === "string" && input.name.trim().length <= 60 ? input.name.trim() : undefined;
  const { sent } = await deliver({ kind: input.kind, lang: input.lang, name }, place.secret, [testNotice(input.lang)], sender.account);
  if (!sent.ok) return c.json({ error: sent.error }, 502);
  // It works, so stop waiting with what is left to send.
  if (saved && !fresh) await db.update(channels).set({ ...healthy, ...(sent.secret ? { secret: sealAddress(saved.id, sent.secret) } : {}) })
    .where(eq(channels.id, saved.id));
  return c.json({ ok: true, status: sent.status, refused: sent.refused });
});

// ── Telegram: which bot, and which chat ──
// With a token that was just typed, or with the one of a saved channel.
async function telegramToken({ token, id }: Input) {
  if (token !== undefined) return botToken(token);
  const saved = await savedAs(id);
  return saved?.kind === "telegram" ? targetOf(saved)?.token ?? null : null;
}
// The page asks every two seconds while it waits for somebody to press Start.
const mayAsk = () => rateLimit("notify-telegram", { windowMs: 60_000, max: 90 });

notificationsRoutes.post("/telegram/bot", async c => {
  const token = await telegramToken(await c.req.json<Input>().catch(() => ({} as Input)));
  if (!token) return c.json({ error: "token" }, 400);
  if (!mayAsk()) return c.json({ error: "limited" }, 429);
  const got = await readBot(token);
  return got.ok ? c.json({ username: got.username }) : c.json({ error: got.error }, 502);
});

notificationsRoutes.post("/telegram/chat", async c => {
  const input = await c.req.json<Input & { code?: unknown }>().catch(() => ({} as Input & { code?: unknown }));
  const token = await telegramToken(input), code = typeof input.code === "string" && /^[\w-]{16,64}$/.test(input.code) ? input.code : null;
  const chat = code ? null : chatId(input.chat);
  if (!token) return c.json({ error: "token" }, 400);
  if (!code && !chat) return c.json({ error: "chat" }, 400);
  if (!mayAsk()) return c.json({ error: "limited" }, 429);
  const got = code ? await findChat(token, code) : await readChat(token, chat!);
  return got.ok ? c.json({ chat: got.chat }) : c.json({ error: got.error }, 502);
});

notificationsRoutes.patch("/settings", async c => {
  const { baseUrl, versionCheck } = await c.req.json<{ baseUrl?: unknown; versionCheck?: unknown }>().catch(() => ({ baseUrl: undefined, versionCheck: undefined }));
  if (typeof versionCheck === "boolean" && baseUrl === undefined) {
    if (versionCheck && !ownVersion) return c.json({ error: "version" }, 409);
    await switchVersionCheck(versionCheck);
    note(c, "settings.notify", null, { fields: ["version"] });
    if (versionCheck) void checkVersion();
    return c.json({ version: versionView(await readSettings()) });
  }
  const address = baseUrl === null ? null : webAddress(baseUrl);
  if (baseUrl !== null && !address) return c.json({ error: "baseUrl" }, 400);
  await db.insert(notifySettings).values({ id: 1, baseUrl: address }).onConflictDoUpdate({ target: notifySettings.id, set: { baseUrl: address } });
  note(c, "settings.notify", null, { fields: ["address"] });
  return c.json({ baseUrl: address });
});

notificationsRoutes.post("/version", async c => {
  if (!ownVersion) return c.json({ error: "version" }, 409);
  if (!rateLimit("notify-version", { windowMs: 60_000, max: 5 })) return c.json({ error: "limited" }, 429);
  try { return c.json({ newer: await lookNow() }); } catch (e) {
    console.warn("[version] could not look for a newer version:", (e as Error).message);
    return c.json({ error: "unreachable" }, 502);
  }
});

// ── Dorack, updated by the agent on the same host ──
// The page of the version from before asks the new one, so this answer has to
// keep its shape: own, and last with to, state and reason.
notificationsRoutes.get("/version/update", async c => {
  const view = await dorackUpdateView();
  return view ? c.json(view) : c.json({ error: "starting" }, 503);
});

// It replaces what runs here, so it takes a code each time, like updating agents.
notificationsRoutes.post("/version/update", async c => {
  const body = await c.req.json<{ version?: unknown; code?: unknown }>().catch(() => null);
  if (typeof body?.version !== "string" || typeof body.code !== "string") return c.json({ error: "invalid" }, 400);
  const user = c.get("user");
  if (!await twoFactorOf(user.id)) return c.json({ error: "two_factor_off" }, 409);
  const { version, code } = body, why = await cannotUpdateDorack(version);
  if (why) return c.json({ error: why }, 409);
  const { result, left } = await confirmByCode(user.id, getCookie(c, SESSION_COOKIE)!, code);
  if (result === "signed_out") {
    clearSessionCookie(c);
    return c.json({ error: result }, 401);
  }
  if (result !== "ok") return c.json({ error: result, left }, 403);
  if (!await startDorackUpdate(version, user.username)) return c.json({ error: "running" }, 409);
  note(c, "settings.dorack-update", null, { text: version });
  return c.json({ ok: true }, 202);
});

// ── The repository that a cluster is deployed from ──
notificationsRoutes.post("/version/overlay", async c => {
  const { repo, path } = await c.req.json<{ repo?: unknown; path?: unknown }>().catch(() => ({ repo: undefined, path: undefined })), overlay = overlayOf(repo, path);
  if (typeof overlay === "string") return c.json({ error: overlay }, 400);
  await db.insert(notifySettings).values({ id: 1, overlay }).onConflictDoUpdate({ target: notifySettings.id, set: { overlay } });
  note(c, "settings.overlay", null, { text: overlay.repo });
  return c.json({ overlay });
});

notificationsRoutes.delete("/version/overlay", async c => {
  await db.update(notifySettings).set({ overlay: null }).where(eq(notifySettings.id, 1));
  note(c, "settings.overlay-off");
  return c.json({ ok: true });
});

// ── The service that notices when Dorack itself stops ──
notificationsRoutes.post("/pulse", async c => {
  if (!env.AUTH_SECRET_SET) return c.json({ error: "secret" }, 409);
  const address = pulseAddress((await c.req.json<{ address?: unknown }>().catch(() => ({ address: undefined }))).address);
  if (!address) return c.json({ error: "url" }, 400);
  if (!rateLimit("notify-test", { windowMs: 60_000, max: 10 })) return c.json({ error: "limited" }, 429);
  const got = await sendPulse(address);
  if (!got.ok) return c.json({ error: got.error }, 502);
  await savePulse(address);
  note(c, "settings.pulse-on");
  return c.json({ pulse: pulseView(await readSettings()) });
});

notificationsRoutes.delete("/pulse", async c => {
  await savePulse(null);
  note(c, "settings.pulse-off");
  return c.json({ ok: true });
});
