// What a report says, in words. Pure, and shared with the web app, so that the
// page, a mail, a runbook and an AI all read the same sentences.

import { decimal, type Lang } from "../lib/languages.js";
import { duration, reasonText } from "../notify/message.js";
import { textsOf } from "../notify/words/index.js";
import { daysOf, NEED, periodOf, type Change, type Report, type ReportEvent, type ReportKind, type ReportServer } from "./report-rules.js";

const MINUTE = 60_000, HOUR = 60 * MINUTE;
export interface About { kind: ReportKind; day: string; zone: string; lang: Lang }

export const percent = (value: number) => Math.round(value) + "%";
/** How much more it is. Points of a percentage, so there is no sign for them. */
export const signed = (by: number | null, digits = 0) => {
  if (by === null) return "–";
  const text = Math.abs(by).toFixed(digits);
  return Number(text) === 0 ? "0" : (by > 0 ? "+" : "−") + text;
};
/** In GB, as everywhere. */
export function sizeOf(gb: number, lang: Lang) {
  const [value, unit] = gb >= 1000 ? [gb / 1024, "TB"] : [gb, "GB"];
  return (value < 100 ? decimal(lang, String(Math.round(value * 10) / 10)) : Math.round(value)) + "\u00a0" + unit;
}
export const dated = (options: Intl.DateTimeFormatOptions) => (at: number, { lang, zone }: Pick<About, "lang" | "zone">) => new Intl.DateTimeFormat(lang, { timeZone: zone, ...options }).format(at);
/** 12월 18일 (금) 03:24 */
export const moment = dated({ month: "short", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export const dayName = dated({ month: "short", day: "numeric", weekday: "short" });
const date = dated({ month: "long", day: "numeric" });

/** 12월 14일 ~ 20일, or 2026년 11월. The year of a week only if it is another one than now. */
export function periodName({ kind, day, lang }: Pick<About, "kind" | "day" | "lang">, now = Date.now()) {
  const from = Date.parse(day), year = day.slice(0, 4) !== String(new Date(now).getUTCFullYear());
  if (kind === "month") return new Intl.DateTimeFormat(lang, { timeZone: "UTC", year: "numeric", month: "long" }).format(from);
  const { last } = periodOf(kind, day, "UTC");
  const format = new Intl.DateTimeFormat(lang, { timeZone: "UTC", month: "long", day: "numeric", ...(year && { year: "numeric" }) }), to = Date.parse(last);
  // A range in Japanese or Chinese comes as 12/14～12/20, whatever the options say.
  const until = lang === "ja" ? "〜" : lang === "zh-CN" ? "至" : null;
  return until ? format.format(from) + until + format.format(to).replace(new RegExp(`^${day.slice(0, 4)}年`), "") : format.formatRange(from, to).replace(/\s*~\s*/, " ~ ");
}

/** What an event was, such as "Immich check failed". */
export function eventName({ kind, program }: Pick<ReportEvent, "kind" | "program">, lang: Lang) {
  const t = textsOf(lang).report;
  return program && kind === "failed" ? t.failedApp(program) : program && (kind === "jobFailed" || kind === "jobMissed") ? t.jobs[kind](program) : t.what[kind];
}
export function causeName({ cause }: Pick<ReportEvent, "cause">, lang: Lang) {
  const t = textsOf(lang).report;
  return cause && { text: cause.node ? `${cause.node.name} ${t.what[cause.node.kind]}` : t.causes[cause.key], sure: cause.sure };
}
const NAMED = 3;
/** Who failed along with it, by name as far as that is allowed. */
export function alsoNames({ uid, others, unnamed = 0 }: Pick<ReportEvent, "uid" | "others" | "unnamed">, lang: Lang) {
  const names = [...new Set(others.map(one => [one.uid !== uid && one.name, one.program].filter(Boolean).join(" ")))].filter(Boolean), { report, more } = textsOf(lang);
  return [...names.slice(0, NAMED), names.length > NAMED && more(names.length - NAMED), unnamed > 0 && report.andOthers(unnamed)].filter(Boolean).join(", ");
}
/** Below an event: how long, whether it restarted, what was wrong, who else. */
export function eventNote(event: ReportEvent, lang: Lang, now = Date.now()) {
  const t = textsOf(lang).report, { kind, from, to, boot, reason } = event, also = alsoNames(event, lang);
  return [kind !== "boot" && duration((to ?? now) - from, lang), kind === "failed" && reasonText(reason ?? null, lang), boot && kind !== "boot" && t.what.boot, also && `${t.also}: ${also}`].filter(Boolean).join(" · ");
}

export interface Told { title: string; lines: string[]; cause?: { text: string; sure: boolean } | null }
/** A change as a sentence, and what else is known about it. Process names only for whoever may have them. */
export function told(change: Change, { events }: Pick<Report, "events">, about: About, processes = true): Told {
  const { kind, lang } = about, t = textsOf(lang).report, { name } = change;
  switch (change.what) {
    case "full": {
      const days = Math.min(30, change.line.filter(value => value !== null).length);
      return { title: t.full(name, date(change.full, about)), lines: [t.used(change.disk, percent(change.used), change.left === null ? null : sizeOf(change.left, lang)), t.grew(days, decimal(lang, change.perDay.toFixed(change.perDay < 1 ? 2 : 1)))] };
    }
    case "jump": return { title: t.diskMoved(name, percent(change.from), percent(change.used), change.used > change.from), lines: change.disk ? [t.diskName(change.disk)] : [] };
    case "total": return change.of === "mem" ? { title: t.memSize(name, sizeOf(change.from, lang), sizeOf(change.total, lang), change.total > change.from), lines: [t.newSize] }
      : { title: t.diskSize(name, sizeOf(change.from, lang), sizeOf(change.total, lang), change.total > change.from), lines: change.disk ? [t.diskName(change.disk)] : [] };
    case "usage": {
      const what = t[change.of], up = change.mean > change.from;
      return { title: t.moved(name, what, percent(change.from), percent(change.mean), up), lines: [
        ...(change.since === null ? [] : [t.since(dayName(change.since, about), up)]), ...(change.usual ? [t.usual(kind, change.usual.of, percent(change.usual.mean))] : []), ...(change.top && processes ? [t.top(what, change.top)] : [])] };
    }
    case "event": {
      const event = events.find(one => one.id === change.id);
      if (!event) return { title: name, lines: [] };
      const { why, times = [] } = change, own = event.kind, check = event.program, when = moment(event.from, about), time = duration((event.to ?? event.from) - event.from, lang);
      const also = alsoNames(event, lang), others = new Set(event.others.filter(one => one.uid !== event.uid).map(one => one.uid)).size + (event.unnamed ?? 0), cause = causeName(event, lang);
      const known = also ? [`${t.also}: ${also}`] : [], one = own === "boot" ? "boot" : own === "failed" ? "failed" : "lost";
      if (why === "open") return { title: t.going[own === "stopped" || own === "quit" || own === "failed" ? own : "lost"](name, check, when), lines: [t.stillGoing, ...known], cause: own === "stopped" || own === "quit" ? null : cause };
      if (why === "often") {
        const all = times.reduce((sum, { from, to }) => sum + (to ?? from) - from, 0);
        return { title: t.often[one](name, check, times.length, kind), lines: [one === "boot" ? t.last(when) : t.inAll(duration(all, lang), when)], cause };
      }
      return { title: why === "others" ? t.along[one](name, check, time, others) : t.long[one](name, check, time), lines: [t.began(when, time), ...(event.boot && own !== "boot" ? [t.restarted] : []), ...known], cause };
    }
  }
}

/** What the averages leave out. */
export function gapsText({ servers, deaf }: Pick<Report, "servers" | "deaf">, lang: Lang) {
  const { report: t, more } = textsOf(lang), some = servers.filter(one => one.share < .98).sort((a, b) => a.share - b.share);
  const list = [...some.slice(0, NAMED).map(one => `${one.name} ${Math.floor(one.share * 100)}%`), some.length > NAMED && more(some.length - NAMED)].filter(Boolean).join(", ");
  return [some.length > 0 && t.recorded(list), deaf >= HOUR && t.deaf(duration(deaf, lang))].filter((one): one is string => !!one);
}
/** An average of a few hours says nothing about a week. */
export const enough = ({ share }: Pick<ReportServer, "share">) => share >= NEED;
/** The names of the days below a graph, or of the weeks. */
export const daysIn = ({ kind, day, zone }: Pick<About, "kind" | "day" | "zone">) => daysOf(periodOf(kind, day, zone), zone);
