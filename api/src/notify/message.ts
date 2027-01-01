// What a message says, in words. Pure. The channels only lay it out.
//
// A messenger is somebody else's server. Only names, times and a known reason
// go there. The text of an error can hold an address, so it stays here. The
// words themselves are in words/, one file for each language.

import { reasonOf } from "../health/reasons.js";
import type { Lang } from "../lib/languages.js";
import { textsOf, type Words } from "./words/index.js";

export type Named = { uid: string; name: string; tags: string[]; program?: string };
export type Reason = { name: string; value?: string };
/** An outage as it was when it was noticed. Names may change afterwards. */
export type Opened = {
  cause: Named & { id: string }; since: number; reason: Reason | null;
  others: Named[]; runbooks: { id: string; title: string }[];
};
export type Closed = { recovered: Named[]; remaining: Named[] };
export type Notice = {
  tone: "err" | "warn" | "ok" | "info"; title: string;
  /** Shown in the reader's own time zone where the messenger can do that. */
  at?: number; line: string;
  /** In place of the line: one for each disk. What is only expected of it comes after all of them. */
  rows?: { name: string; text: string; more?: string }[];
  lists: { title: string; names: string[] }[];
  runbooks: { title: string; url?: string }[]; url?: string;
  /** The line for places that cannot show a time to each reader: how long it has lasted. */
  brief: string;
  /** The same outage has the same one when it is over. */
  id: string;
  /** What a mail says in place of the line. A number is a time. */
  table?: [label: string, value: string | number][];
  /** For disks that were told of together and have room again one after the other. */
  own?: string;
  /** For programs. */
  facts: Facts;
};
export type Facts = {
  node: { id: string; name: string; tags: string[]; program: string | null };
  reason: { code: string; text: string } | null; since: number; recoveredAt: number | null;
  others: string[]; remaining: string[];
  disks?: { path: string | null; system: boolean; usedPercent: number; freeGb: number | null; fullAt: number | null }[];
  job?: { id: string; name: string; problem: "failed" | "missed"; exitCode: number | null; dueAt: number | null; graceMinutes: number };
};

const reasonIn = ({ reasons }: Words, name: string): string | undefined => Object.hasOwn(reasons, name) ? reasons[name as keyof typeof reasons] : undefined;

/** Null when there are no safe words for it. Then the message leaves it out. */
export function reasonFor(message?: string): Reason | null {
  const ready = message?.match(/^(\d+\/\d+) (?:instances|pods) ready/), http = message?.match(/^HTTP (\d{3})\b/);
  if (ready) return { name: "ready", value: ready[1] };
  if (http) return { name: "http", value: http[1] };
  const found = reasonOf(message);
  const name = found && { cronFailedAt: "cronFailed", k8sEmptyDenied: "k8sEmpty" }[found.name] || found?.name;
  const words = name && reasonIn(textsOf("en"), name);
  if (!words) return null;
  // A number is safe to repeat. Anything else came from the other side.
  if (!words.includes("{{value}}")) return { name };
  return /^-?\d{1,6}$/.test(found!.value ?? "") ? { name, value: found!.value } : null;
}

export const reasonText = (reason: Reason | null, lang: Lang) => reason && reasonIn(textsOf(lang), reason.name)?.replace("{{value}}", reason.value ?? "");

/** After so many days without a message, a workflow in Teams gets one that keeps it on. */
export const QUIET_DAYS = 45;

export function duration(ms: number, lang: Lang) {
  const minutes = Math.floor(ms / 60_000), { units, between, moment } = textsOf(lang);
  if (minutes < 1) return moment;
  const parts = [Math.floor(minutes / 1440), Math.floor(minutes / 60) % 24, minutes % 60];
  const first = parts.findIndex(n => n > 0);
  // Two units say enough: "3 d 2 h", "1 h 5 min".
  return parts.map((n, i) => n > 0 && i >= first && i < first + 2 ? n + units[i] : "").filter(Boolean).join(between);
}

const calls = ({ name, program }: Named) => program ? name + " · " + program : name;
export type Scope = { tags: string[] | null };
export const wanted = ({ tags }: Scope, node: Pick<Named, "tags">) => !tags || node.tags.some(tag => tags.includes(tag));
/** Whether a channel wants to hear of this outage. */
export const concerns = (scope: Scope, { cause, others }: Opened) => [cause, ...others].some(node => wanted(scope, node));

// One line per node, even when several of its checks failed.
function names(list: Named[], scope: Scope, cause: Named) {
  return [...new Map(list.filter(node => node.uid !== cause.uid && wanted(scope, node)).map(node => [node.uid, node.name])).values()];
}

export type Channel = Scope & { lang: Lang; baseUrl: string | null };
export const linkTo = (baseUrl: string | null, path: string) => baseUrl ? baseUrl.replace(/\/+$/, "") + path : undefined;

/** A host that is silent may have been switched off on purpose. Say only what is certain. */
export const wordsFor = (t: Words, reason?: string) => ["agentLost", "hostShutdown", "agentQuit"].includes(reason ?? "") ? t.lost : { failed: t.failed, recovered: t.recovered, down: t.down, downLabel: t.mail.down };

/** `closed` with its time makes it a recovery, whether or not the failure was sent before. */
export function noticeOf(channel: Channel, id: string, opened: Opened, done?: { closed: Closed; at: number }, now = Date.now()): Notice {
  const texts = textsOf(channel.lang), { cause, since, reason, others, runbooks } = opened;
  const t = { ...texts, ...wordsFor(texts, reason?.name) };
  const words = reason && reasonIn(t, reason.name)?.replace("{{value}}", reason.value ?? "");
  const list = (title: (n: number) => string, found: string[]) => found.length ? [{ title: title(found.length), names: found }] : [];
  const pick = (nodes: Named[] = []) => names(nodes, channel, cause);
  const along = pick(done ? done.closed.recovered : others), remaining = pick(done?.closed.remaining);
  const common = { id, url: linkTo(channel.baseUrl, "/?node=" + encodeURIComponent(cause.id)), facts: {
    node: { id: cause.id, name: cause.name, tags: cause.tags, program: cause.program ?? null },
    reason: reason && words ? { code: reason.name, text: words } : null, since, recoveredAt: done?.at ?? null, others: along, remaining } };
  if (done) {
    const down = t.down(duration(done.at - since, channel.lang));
    return { ...common, tone: "ok", title: t.recovered(calls(cause)), at: done.at, line: [t.back, down].join(" · "), brief: down,
      lists: [...list(t.alsoBack, along), ...list(t.remaining, remaining)], runbooks: [] };
  }
  return { ...common, tone: "err", title: t.failed(calls(cause)), at: since, line: [t.since, words].filter(Boolean).join(" · "),
    brief: [now - since < 60_000 ? t.now : t.ago(duration(now - since, channel.lang)), words].filter(Boolean).join(" · "),
    lists: list(t.others, along),
    runbooks: runbooks.map(({ id, title }) => ({ title, url: linkTo(channel.baseUrl, "/runbooks/" + encodeURIComponent(id)) })) };
}

export function testNotice(lang: Lang): Notice {
  const { test: [title, line, name], reasons } = textsOf(lang);
  return { tone: "info", title, line, brief: line, lists: [], runbooks: [], id: "00000000-0000-0000-0000-000000000000",
    facts: { node: { id: "example-node", name, tags: ["example"], program: null }, reason: { code: "timeout", text: reasons.timeout },
      since: Date.now(), recoveredAt: null, others: [], remaining: [] } };
}

export function quietNotice(lang: Lang): Notice {
  const [title, line] = textsOf(lang).quiet(QUIET_DAYS);
  return { ...testNotice(lang), title, line, brief: line };
}

const MOST_ROWS = 10;
/** The disks, line by line, and what is expected of them. The fullest come first. */
export function rowsOf({ rows = [] }: Pick<Notice, "rows">, lang: Lang) {
  const shown = rows.slice(0, MOST_ROWS).map(row => ({ ...row, name: row.name.length > 80 ? row.name.slice(0, 79) + "…" : row.name }));
  return { said: [...shown.map(({ name, text }) => name + " · " + text), ...(rows.length > MOST_ROWS ? [textsOf(lang).more(rows.length - MOST_ROWS)] : [])],
    expected: shown.flatMap(({ name, more }) => more ? [name + " · " + more] : []) };
}

/** Without any layout. `max` is how long each list of names may get. */
export function plainText({ brief, rows, lists }: Notice, lang: Lang, max: number) {
  const { said, expected } = rowsOf({ rows }, lang);
  return [brief, ...said, ...expected, ...lists.map(({ title, names }) => {
    const { names: some, more } = fit(names, lang, max);
    return `${title}: ${[...some, more].filter(Boolean).join(", ")}`;
  })].filter(Boolean).join("\n");
}

/** As many names as fit, and how many are left. */
export function fit(list: string[], lang: Lang, max: number) {
  const short = list.map(name => name.length > 60 ? name.slice(0, 59) + "…" : name);
  let used = 0, count = 0;
  while (count < short.length && used + short[count].length + 2 <= max) used += short[count++].length + 2;
  return { names: short.slice(0, count), more: count < short.length ? textsOf(lang).more(short.length - count) : undefined };
}
