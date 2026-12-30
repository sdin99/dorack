// Turns failures into outages and sends the messages about them. Everything
// that matters is in the database: a restart neither loses nor repeats one.

import { and, eq, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { agentOf, stateOf } from "../agents/store.js";
import { dockerDown } from "../agents/policy.js";
import { db } from "../db/index.js";
import { alerts, channels, deliveries, diskAlerts, diskDeliveries, edges, jobDeliveries, nodes, notifySettings, outages, reportDeliveries, runbooks } from "../db/schema.js";
import { currentHealth } from "../health/current.js";
import type { LabNode } from "../health/causes.js";
import { customOf } from "../lib/custom-software.js";
import { langOf, type Lang } from "../lib/languages.js";
import { loopDone, loopStarted, loopStopped } from "../lib/loops.js";
import { collectorPolicy } from "../lib/node-write.js";
import { seal, unseal } from "../lib/seal.js";
import type { Tx } from "../lib/software-links.js";
import { discordMessage, sendDiscord } from "./discord.js";
import { diskNotice } from "./disk-notice.js";
import { notAtWork, ofAlerts, watchDisks } from "./disks.js";
import { jobNotice } from "./job-notice.js";
import { announceJobs, ofRun, waitingJobs, type JobWaiting } from "./jobs.js";
import { concerns, linkTo, noticeOf, QUIET_DAYS, quietNotice, reasonFor, type Closed, type Named, type Notice, type Opened } from "./message.js";
import { plan, type Alert, type Cause } from "./plan.js";
import { mailMessage, readAccount, readPlace, sendMail, type MailAccount, type Message } from "./mail.js";
import { ntfyMessage, readNtfy, sendNtfy } from "./ntfy.js";
import { programName } from "./programs.js";
import { reportMail } from "./report-mail.js";
import { getsOf, isKind, type Failure, type Kind, type SendError, type Sent } from "./send.js";
import { sendSlack, slackMessage } from "./slack.js";
import { sendTeams, teamsMessage } from "./teams.js";
import { readTarget, sendTelegram, telegramMessage } from "./telegram.js";
import { readWebhook, sendWebhook, webhookBody } from "./webhook.js";
import { onlyFor } from "../usage/report-rules.js";
import { readReport, reportSettings, type SavedReport } from "../usage/reports.js";

const EVERY_MS = 5_000;
// Nobody needs yesterday's message.
const OLD_MS = 24 * 60 * 60_000;
const RETRY_MS = [15_000, 60_000, 5 * 60_000, 15 * 60_000, 30 * 60_000];
/** Trying again cannot help. Only a change of the channel does. */
export const isFinal = (error: string | null) => ["gone", "forum", "token", "unreadable"].includes(error ?? "");
// These go on until somebody puts it right, here, in Slack, at the mail server or at Microsoft.
const isRefused = (error: string | null) => ["archived", "login", "tenant", "app", "appSecret", "appExpired", "signIn", "permission", "mailbox"].includes(error ?? "");
/** Whether the app should say so. A short break of the network is no news. */
export const isFailing = (channel: { failures: number; error: string | null }) => channel.failures >= 3 || isRefused(channel.error) || isFinal(channel.error);

let timer: NodeJS.Timeout | null = null;
let running = false;

export function startNotifier() {
  if (timer) return;
  loopStarted("alerts", EVERY_MS);
  timer = setInterval(() => void tick(), EVERY_MS);
}

export function stopNotifier() {
  loopStopped("alerts");
  if (timer) clearInterval(timer);
  timer = null;
}

async function tick() {
  if (running) return;
  running = true;
  try {
    await db.transaction(update);
    await sendAll();
    await sendReports();
    await wakeQuiet();
    await watchDisks();
    await sendDisks();
    await sendJobs();
    loopDone("alerts");
  } catch (e) {
    console.error("[notify] tick failed:", e);
  } finally {
    running = false;
  }
}

const context = (id: string) => "channel:" + id;
export const sealAddress = (id: string, address: string) => seal(context(id), address);
export const openAddress = (row: { id: string; secret: string }) => unseal(context(row.id), row.secret);

type NodeRow = typeof nodes.$inferSelect;
type Read = { status?: string; message?: string; consecutiveFailures?: number };
const observedOf = (node: NodeRow) => (node.meta.observed ?? {}) as { health?: Read; software?: Record<string, { health?: Read }> };

function named(node: NodeRow, checkKey: string, kept?: string | null): Named {
  const program = checkKey === "infra" ? undefined : customOf(node.meta, checkKey)?.name ?? kept ?? programName(checkKey);
  return { uid: node.uid, name: node.name, tags: node.tags, ...(program ? { program } : {}) };
}

// A host that is late, or whose check has not failed often enough yet.
function undecided(node: NodeRow) {
  const agent = agentOf(node.uid), health = observedOf(node).health;
  return (!!agent && stateOf(agent, node.meta.probe) === "late") || (health?.status !== "err" && (health?.consecutiveFailures ?? 0) > 0);
}

async function update(tx: Tx) {
  const live = await tx.select().from(outages).where(isNull(outages.closedAt));
  const found = await tx.select({
    id: alerts.id, nodeUid: alerts.nodeUid, checkKey: alerts.checkKey, detail: alerts.detail,
    createdAt: alerts.createdAt, closedAt: alerts.closedAt, outageId: alerts.outageId,
    ended: sql<boolean>`exists (select 1 from ${alerts} e where e.incident_id = ${alerts.incidentId} and e.event_kind = 'ended')`,
  }).from(alerts).where(and(eq(alerts.eventKind, "opened"), isNotNull(alerts.nodeUid), isNotNull(alerts.checkKey), or(
    isNull(alerts.closedAt), live.length ? inArray(alerts.outageId, live.map(row => row.id)) : undefined)));
  if (!found.length && !live.length) return;

  const now = Date.now();
  const all = await tx.select().from(nodes).where(isNull(nodes.archivedAt));
  const links = await tx.select().from(edges);
  const byUid = new Map(all.map(node => [node.uid, node]));
  const lab: Record<string, LabNode> = Object.fromEntries(all.map(node =>
    [node.id, { ...node, currentHealth: currentHealth(node.meta, collectorPolicy, now) }]));
  const steps = plan({
    nodes: lab, edges: links, now, unsure: all.filter(undecided).map(node => node.id),
    outages: live.map(row => ({ ...row, recoveredAt: row.recoveredAt?.getTime() ?? null })),
    alerts: found.map((row): Alert => ({ ...row, nodeUid: row.nodeUid!, checkKey: row.checkKey!,
      since: row.createdAt.getTime(), closedAt: row.closedAt?.getTime() ?? null })),
  });
  if (!steps.length) return;

  const rows = new Map(found.map(row => [row.id, row]));
  const people = await tx.select().from(channels);
  // A node may be gone by now. Its last message names it.
  const known = new Map(live.flatMap(row => [row.opened.cause, ...row.opened.others]).map(one => [one.uid, one]));
  const name = (id: string): Named[] => {
    const row = rows.get(id)!, node = byUid.get(row.nodeUid!), old = known.get(row.nodeUid!);
    return node ? [named(node, row.checkKey!, row.detail)] : old ? [old] : [];
  };
  const others = (ids: string[], cause: Cause) => ids.filter(id => rows.get(id)!.nodeUid !== cause.nodeUid
    || rows.get(id)!.checkKey !== cause.checkKey).flatMap(name);
  const move = (ids: string[], outageId: string) =>
    ids.length ? tx.update(alerts).set({ outageId }).where(inArray(alerts.id, ids)) : undefined;
  const merge = async (ids: string[], outageId: string) => {
    if (!ids.length) return;
    await tx.update(alerts).set({ outageId }).where(inArray(alerts.outageId, ids));
    await tx.delete(outages).where(inArray(outages.id, ids));
  };
  // `told` are the channels that have already read of it in an earlier message.
  const announce = async (outageId: string, opened: Opened, told?: string[]) => {
    const list = people.filter(channel => getsOf(channel).includes("alerts") && concerns(channel, opened) && (!told || told.includes(channel.id)));
    if (list.length) await tx.insert(deliveries).values(list.map(channel =>
      ({ outageId, channelId: channel.id, openedSentAt: told && new Date() }))).onConflictDoNothing();
  };

  for (const step of steps) {
    if (step.do === "recovering") {
      await tx.update(outages).set({ recoveredAt: step.at === null ? null : new Date(step.at) }).where(eq(outages.id, step.outage));
    } else if (step.do === "join") {
      const outage = live.find(row => row.id === step.outage)!;
      // A check that comes and goes joins every time, but is named once.
      const all = [...outage.opened.others, ...others(step.alerts, { nodeUid: outage.nodeUid, checkKey: outage.checkKey, since: 0 })];
      const opened = { ...outage.opened, others: [...new Map(all.map(one => [one.uid + "\n" + one.program, one])).values()] };
      outage.opened = opened;
      await move(step.alerts, outage.id);
      await merge(step.merged, outage.id);
      await tx.update(outages).set({ opened }).where(eq(outages.id, outage.id));
      // Someone who follows only the new ones has not heard of it.
      await announce(outage.id, opened);
    } else if (step.do === "open") {
      const { cause } = step, node = byUid.get(cause.nodeUid)!, observed = observedOf(node);
      const own = step.alerts.map(id => rows.get(id)!).find(row => row.nodeUid === cause.nodeUid && row.checkKey === cause.checkKey);
      const message = !own ? dockerDown.message : cause.checkKey === "infra" ? observed.health?.message : observed.software?.[cause.checkKey]?.health?.message;
      const help = await tx.select({ id: runbooks.id, title: runbooks.title }).from(runbooks)
        .where(sql`${runbooks.nodeRefs} ? ${node.id}`).orderBy(sql`${runbooks.category} = 'incident' desc`, runbooks.title).limit(3);
      const opened: Opened = { cause: { id: node.id, ...named(node, cause.checkKey, own?.detail) }, since: cause.since,
        reason: reasonFor(message), others: others(step.alerts, cause), runbooks: help };
      const told = step.told === undefined ? undefined
        : (await tx.select().from(deliveries).where(eq(deliveries.outageId, step.told))).map(row => row.channelId);
      const same = { nodeUid: cause.nodeUid, checkKey: cause.checkKey };
      const [made] = await tx.insert(outages).values({ ...same, opened }).onConflictDoNothing().returning({ id: outages.id });
      const { id } = made ?? (await tx.select({ id: outages.id }).from(outages)
        .where(and(eq(outages.nodeUid, same.nodeUid), eq(outages.checkKey, same.checkKey), isNull(outages.closedAt))))[0];
      await move(step.alerts, id);
      await merge(step.merged, id);
      await announce(id, opened, told);
    } else {
      const closed: Closed = { recovered: step.recovered.flatMap(name), remaining: step.remaining.flatMap(name) };
      await tx.update(outages).set({ closed, recoveredAt: new Date(step.at), closedAt: new Date() }).where(eq(outages.id, step.outage));
      // Whoever removed the check knows. The failures went away with it.
      if (step.quiet) await tx.update(deliveries).set({ openedSentAt: sql`coalesce(opened_sent_at, now())`, closedSentAt: sql`now()` })
        .where(eq(deliveries.outageId, step.outage));
    }
  }
}

type ChannelRow = typeof channels.$inferSelect;
type Waiting = { channel: ChannelRow; delivery: typeof deliveries.$inferSelect; outage: typeof outages.$inferSelect };

const mayTry = or(isNull(channels.nextTryAt), lte(channels.nextTryAt, sql`now()`));

async function sendAll() {
  const rows: Waiting[] = await db.select({ channel: channels, delivery: deliveries, outage: outages }).from(deliveries)
    .innerJoin(channels, eq(channels.id, deliveries.channelId)).innerJoin(outages, eq(outages.id, deliveries.outageId))
    .where(and(mayTry, or(isNull(deliveries.openedSentAt), and(isNull(deliveries.closedSentAt), isNotNull(outages.closedAt)))))
    .orderBy(outages.createdAt);
  const now = Date.now(), byChannel = new Map<string, Waiting[]>(), old: Waiting[] = [];
  for (const row of rows) {
    if (now - (row.outage.closedAt ?? row.outage.createdAt).getTime() > OLD_MS) old.push(row);
    // What this version cannot send waits as it is, for the version that can.
    else if (!isKind(row.channel.kind)) continue;
    // It works again, so wait and say both at once.
    else if (!isFinal(row.channel.error) && !(row.outage.recoveredAt && !row.outage.closedAt)) {
      byChannel.set(row.channel.id, [...(byChannel.get(row.channel.id) ?? []), row]);
    }
  }
  if (old.length) await done(old);
  if (!byChannel.size) return;
  const baseUrl = await readBaseUrl();
  await together([...byChannel.values()].map(waiting => sendTo(waiting, baseUrl)));
}

/** One that fails to save must not hide that the others are still sending. */
async function together(sending: Promise<void>[]) {
  for (const { status, reason } of (await Promise.allSettled(sending)).filter(result => result.status === "rejected"))
    console.error("[notify] could not save what was sent:", status, reason);
}

// Microsoft turns off a workflow that has not run for 90 days, and warns its owner a month before.
async function wakeQuiet() {
  const quiet = await db.select().from(channels).where(and(eq(channels.kind, "teams"), mayTry,
    lt(sql`coalesce(${channels.lastSentAt}, ${channels.createdAt})`, sql`now() - make_interval(days => ${QUIET_DAYS})`)));
  await together(quiet.filter(channel => !isFinal(channel.error)).map(async channel => void await say(channel, deliver(channel, openAddress(channel), [quietNotice(channel.lang)]))));
}

async function done(rows: Waiting[]) {
  for (const { delivery, outage } of rows) {
    await db.update(deliveries).set({ openedSentAt: delivery.openedSentAt ?? new Date(), ...(outage.closedAt ? { closedSentAt: new Date() } : {}) })
      .where(and(eq(deliveries.outageId, delivery.outageId), eq(deliveries.channelId, delivery.channelId)));
  }
}

// ── Reports. Whoever wants them is written down once one is made (usage/reports.ts) ──
export async function sendReports() {
  const rows = await db.select({ channel: channels, delivery: reportDeliveries }).from(reportDeliveries).innerJoin(channels, eq(channels.id, reportDeliveries.channelId))
    .where(and(mayTry, isNull(reportDeliveries.sentAt))).orderBy(reportDeliveries.madeAt), byChannel = new Map<string, typeof rows>();
  for (const row of rows) if (!isFinal(row.channel.error)) byChannel.set(row.channel.id, [...(byChannel.get(row.channel.id) ?? []), row]);
  await together([...byChannel.values()].map(async waiting => {
    for (const { channel, delivery: { reportId, madeAt } } of waiting) {
      const own = and(eq(reportDeliveries.reportId, reportId), eq(reportDeliveries.channelId, channel.id)), report = Date.now() - madeAt.getTime() < OLD_MS ? await readReport(reportId, () => false) : null;
      const mail = report && getsOf(channel).includes(report.kind) ? await reportFor(channel, report) : null;
      // It was deleted, nobody wants it any more, or there is nothing in it for these tags.
      if (!mail) await db.delete(reportDeliveries).where(own);
      else if (!await say(channel, deliverMail(openAddress(channel), () => mail), async () => { await db.update(reportDeliveries).set({ sentAt: new Date() }).where(own); })) return;
    }
  }));
}

/** The report as this channel may see it: only the nodes that have one of its tags. */
async function reportFor(channel: ChannelRow, { id, kind, day, zone, madeAt, content }: SavedReport, again = ""): Promise<Message | null> {
  const { tags } = channel, some = tags && new Set((await db.select({ uid: nodes.uid, tags: nodes.tags }).from(nodes)).filter(node => node.tags.some(tag => tags.includes(tag))).map(node => node.uid));
  const report = some ? onlyFor(content, uid => some.has(uid)) : content;
  if (!report.servers.length && !report.events.length) return null;
  return reportMail(report, { kind, day, zone, lang: langOf(channel.lang) }, { id: `${id}.${channel.id.slice(0, 8)}${again}`, name: channel.name, madeAt, url: linkTo(await readBaseUrl(), "/monitoring/reports?report=" + id) });
}

/** Because somebody asked for it, right now. It is a mail of its own, even if the report has been there before. */
export async function mailReport(channelId: string, reportId: string): Promise<{ ok: true; refused?: string[] } | { ok: false; error: SendError | "unreadable" | "missing" | "nothing" }> {
  const [channel] = await db.select().from(channels).where(and(eq(channels.id, channelId), eq(channels.kind, "mail"))), report = channel && await readReport(reportId, () => false);
  if (!channel || !report) return { ok: false, error: "missing" };
  const mail = await reportFor(channel, report, "." + Date.now().toString(36));
  if (!mail) return { ok: false, error: "nothing" };
  const { sent } = await deliverMail(openAddress(channel), () => mail);
  if (!sent.ok) return { ok: false, error: sent.error };
  await db.update(channels).set({ ...healthy, lastSentAt: new Date() }).where(and(eq(channels.id, channel.id), eq(channels.secret, channel.secret)));
  return { ok: true, refused: sent.refused };
}

// ── Disks. Who hears of which one is decided in disks.ts ──
type DiskWaiting = { channel: ChannelRow; delivery: typeof diskDeliveries.$inferSelect; alert: typeof diskAlerts.$inferSelect; node: { id: string; uid: string; name: string; tags: string[] } };
export async function sendDisks(now = Date.now()) {
  const rows: DiskWaiting[] = await db.select({ channel: channels, delivery: diskDeliveries, alert: diskAlerts, node: { id: nodes.id, uid: nodes.uid, name: nodes.name, tags: nodes.tags } }).from(diskDeliveries)
    .innerJoin(channels, eq(channels.id, diskDeliveries.channelId)).innerJoin(diskAlerts, eq(diskAlerts.id, diskDeliveries.alertId)).innerJoin(nodes, eq(nodes.uid, diskAlerts.nodeUid))
    .where(and(mayTry, isNull(nodes.archivedAt), notAtWork, or(isNull(diskDeliveries.openedSentAt), and(isNull(diskDeliveries.closedSentAt), isNotNull(diskAlerts.closedAt)))))
    .orderBy(diskAlerts.openedAt, diskAlerts.disk);
  // One message for all disks of a server that filled up together, and one for those of them that have room again together.
  const byChannel = new Map<string, Map<string, DiskWaiting[]>>(), stamp = new Date(now);
  for (const row of rows) {
    const { channel, delivery, alert } = row, own = ofAlerts(channel.id, [alert.id]);
    if (!getsOf(channel).includes("disk")) await db.delete(diskDeliveries).where(own);
    // Nobody was told while it lasted, or it was so long ago that nobody needs to know.
    else if (alert.closedAt && !delivery.openedSentAt || now - (alert.closedAt ?? alert.openedAt!).getTime() > OLD_MS)
      await db.update(diskDeliveries).set({ openedSentAt: delivery.openedSentAt ?? stamp, ...(alert.closedAt && { closedSentAt: stamp }) }).where(own);
    else if (isKind(channel.kind) && !isFinal(channel.error)) {
      if (!byChannel.has(channel.id)) byChannel.set(channel.id, new Map());
      const groups = byChannel.get(channel.id)!, key = alert.closedAt ? "room " + (delivery.message ?? alert.id) : "low " + alert.nodeUid;
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
  }
  if (!byChannel.size) return;
  const baseUrl = await readBaseUrl(), usual = (await reportSettings()).zone ?? "UTC";
  await together([...byChannel.values()].map(async found => {
    const groups = [...found.values()], { channel } = groups[0][0], address = openAddress(channel);
    const zone = channel.kind === "mail" ? readPlace(address ?? "")?.zone ?? usual : usual;
    const idOf = ([{ alert, delivery }]: DiskWaiting[]) => alert.closedAt && delivery.message || alert.id;
    const notices = groups.map(group => diskNotice({ lang: channel.lang, baseUrl }, { id: idOf(group), own: group[0].alert.id, node: group[0].node, disks: group.map(({ alert }) => alert.said),
      since: Math.min(...group.map(({ alert }) => alert.since.getTime())), easedAt: group[0].alert.closedAt && Math.max(...group.map(({ alert }) => (alert.easedAt ?? alert.closedAt)!.getTime())) }, zone, now));
    await say(channel, deliver(channel, address, notices), async count => {
      for (const group of groups.slice(0, count)) await db.update(diskDeliveries).set(group[0].alert.closedAt ? { closedSentAt: stamp } : { openedSentAt: stamp, message: idOf(group) })
        .where(ofAlerts(channel.id, group.map(({ alert }) => alert.id)));
    });
  }));
}

// ── Jobs. Who hears of which one is decided in jobs.ts ──
export async function sendJobs(now = Date.now()) {
  await announceJobs();
  const stamp = new Date(now), byChannel = new Map<string, JobWaiting[]>();
  for (const row of await waitingJobs()) {
    const { channel, delivery, run } = row, own = ofRun(channel.id, run.id);
    if (!getsOf(channel).includes("jobs")) await db.delete(jobDeliveries).where(own);
    // Nobody was told while it lasted, or it was so long ago that nobody needs to know.
    else if (run.closedAt && !delivery.openedSentAt || now - (run.closedAt ?? run.openedAt!).getTime() > OLD_MS)
      await db.update(jobDeliveries).set({ openedSentAt: delivery.openedSentAt ?? stamp, ...(run.closedAt && { closedSentAt: stamp }) }).where(own);
    else if (isKind(channel.kind) && !isFinal(channel.error)) byChannel.set(channel.id, [...(byChannel.get(channel.id) ?? []), row]);
  }
  if (!byChannel.size) return;
  const baseUrl = await readBaseUrl();
  await together([...byChannel.values()].map(async rows => {
    const { channel } = rows[0];
    const notices = rows.map(({ run, job, node }) => jobNotice({ lang: channel.lang, baseUrl }, { id: run.id, node, job, problem: run.state === "failed" ? "failed" : "missed", code: run.state === "failed" ? run.code : null,
      dueAt: run.dueAt?.getTime() ?? null, since: run.since!.getTime(), doneAt: run.closedAt?.getTime() ?? null }, now));
    await say(channel, deliver(channel, openAddress(channel), notices), async count => {
      for (const { run } of rows.slice(0, count)) await db.update(jobDeliveries).set(run.closedAt ? { closedSentAt: stamp } : { openedSentAt: stamp }).where(ofRun(channel.id, run.id));
    });
  }));
}

// One message per channel and round. What does not fit goes with the next one.
async function sendTo(waiting: Waiting[], baseUrl: string | null) {
  const { channel } = waiting[0];
  const notices = waiting.map(({ outage }) => noticeOf({ ...channel, baseUrl }, outage.id, outage.opened,
    outage.closedAt && outage.closed ? { closed: outage.closed, at: (outage.recoveredAt ?? outage.closedAt).getTime() } : undefined));
  await say(channel, deliver(channel, openAddress(channel), notices), count => done(waiting.slice(0, count)));
}

/** Saves how it went. `heard` gets how many of the notices went out. */
async function say(channel: ChannelRow, sending: ReturnType<typeof deliver>, heard?: (count: number) => Promise<void>) {
  const { sent, count } = await sending;
  // The channel may have been changed meanwhile. Then this says nothing about it.
  const same = and(eq(channels.id, channel.id), eq(channels.secret, channel.secret));
  if (sent.ok) {
    await heard?.(count);
    if (sent.refused) console.warn(`[notify] mail channel ${channel.id}: ${sent.refused.length} of its addresses refused`);
    await db.update(channels).set({ ...healthy, ...(sent.secret ? { secret: sealAddress(channel.id, sent.secret) } : {}), lastSentAt: new Date() }).where(same);
    return true;
  }
  const wait = sent.retryAfterMs ?? RETRY_MS[Math.min(channel.failures, RETRY_MS.length - 1)];
  await db.update(channels).set({ failures: channel.failures + 1, failingSince: channel.failingSince ?? new Date(), error: sent.error,
    nextTryAt: new Date(Date.now() + wait) }).where(same);
  console.warn(`[notify] ${channel.kind} channel ${channel.id}: ${sent.error}`);
  return false;
}

/** The state of a channel that nothing is wrong with. */
export const healthy = { failures: 0, failingSince: null, error: null, nextTryAt: null };

type Delivered = Extract<Sent, { ok: true }> & { refused?: string[] } | Omit<Failure, "error"> & { error: SendError | "unreadable" };
/** Mail goes out with `account`, or with the saved one. */
export async function deliver(channel: { kind: Kind; lang: Lang; name?: string }, secret: string | null, notices: Notice[],
  account?: MailAccount): Promise<{ sent: Delivered; count: number }> {
  const { kind, name } = channel, lang = langOf(channel.lang);
  if (secret && kind === "discord") {
    const { count, body } = discordMessage(notices, lang);
    return { sent: await sendDiscord(secret, body), count };
  }
  if (secret && kind === "telegram") {
    const target = readTarget(secret), { count, html } = telegramMessage(notices, lang);
    if (target) return { sent: await sendTelegram(target, html), count };
  }
  if (secret && kind === "slack") return { sent: await sendSlack(secret, slackMessage(notices[0], lang)), count: 1 };
  if (secret && kind === "teams") return { sent: await sendTeams(secret, teamsMessage(notices[0], lang)), count: 1 };
  if (secret && kind === "ntfy") {
    const target = readNtfy(secret);
    if (target) return { sent: await sendNtfy(target, ntfyMessage(target, notices[0], lang)), count: 1 };
  }
  if (kind === "mail") return deliverMail(secret, zone => mailMessage(notices[0], lang, zone, name), account);
  if (secret && kind === "webhook") {
    const target = readWebhook(secret);
    if (target) return { sent: await sendWebhook(target, webhookBody(notices[0], lang)), count: 1 };
  }
  return { sent: { ok: false, error: "unreadable" }, count: 0 };
}

async function deliverMail(secret: string | null, write: (zone: string) => Message, account?: MailAccount): Promise<{ sent: Delivered; count: number }> {
  const place = readPlace(secret ?? ""), from = place && (account ?? await openAccount());
  return place && from ? { sent: await sendMail(from, place, write(place.zone)), count: 1 } : { sent: { ok: false, error: "unreadable" }, count: 0 };
}

export async function readBaseUrl() {
  const [row] = await db.select().from(notifySettings);
  return row?.baseUrl ?? null;
}

// ── The account that sends all mail ──
const MAIL = "mail account";
export async function openAccount() {
  const [row] = await db.select({ mail: notifySettings.mail }).from(notifySettings);
  return readAccount(unseal(MAIL, row?.mail) ?? "");
}

/** Null removes it. */
export async function saveAccount(tx: Tx, account: MailAccount | null) {
  const mail = account && seal(MAIL, JSON.stringify(account));
  await tx.insert(notifySettings).values({ id: 1, mail }).onConflictDoUpdate({ target: notifySettings.id, set: { mail } });
  // Sealed again, a channel is another one to `sendTo`: what comes back from the old account says nothing about it.
  for (const row of await tx.select().from(channels).where(eq(channels.kind, "mail"))) {
    const place = openAddress(row);
    await tx.update(channels).set({ ...healthy, ...(place ? { secret: sealAddress(row.id, place) } : {}) }).where(eq(channels.id, row.id));
  }
}
