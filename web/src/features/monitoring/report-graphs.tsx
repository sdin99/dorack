// The small graphs beside what changed. They hold no text that is not said
// beside them, and they print as they are.
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { dayAt, momentOf, type Change, type ReportEvent } from "../../../../api/src/usage/report-rules";
import { dated, daysIn, type About } from "../../../../api/src/usage/report-text";

const W = 316, LEFT = 38, TOP = 12, DEEP = 78, MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
type Point = [x: number, y: number];
/** A stretch without values stays a hole. */
const path = (values: (number | null)[], at: (i: number, value: number) => Point) => values.map((value, i) => {
  if (value === null) return "";
  const joined = (values[i - 1] ?? null) !== null, alone = !joined && (values[i + 1] ?? null) === null;
  return (joined ? "L" : "M") + at(i, value).map(one => one.toFixed(1)).join(" ") + (alone ? "h.01" : "");
}).join("");
const day = dated({ month: "short", day: "numeric" }), clock = dated({ hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** Two to four lines at round numbers, with everything in between. */
function scaleOf(values: (number | null)[], top?: number) {
  const known = values.filter(value => value !== null), low = Math.max(0, Math.min(...known) - 1), high = top ?? Math.min(100, Math.max(...known) + 1);
  const step = [5, 10, 20, 25, 50].find(one => Math.ceil(high / one) - Math.floor(low / one) <= 3) ?? 50, from = Math.floor(low / step) * step, to = Math.max(from + step, Math.ceil(high / step) * step);
  return { y: (value: number) => TOP + (to - value) / (to - from) * DEEP, lines: Array.from({ length: Math.round((to - from) / step) + 1 }, (_, i) => from + i * step) };
}
const Grid = ({ y, lines }: ReturnType<typeof scaleOf>) => <>{lines.map(value => <g key={value}><path className="rp-grid" d={`M${LEFT} ${y(value)}H${W}`} /><text x="0" y={y(value) + 4}>{value}%</text></g>)}</>;

/** The end of a line, where its value stands. */
const End = ({ x, y, text, low }: { x: number; y: number; text: string; low?: boolean }) => <><circle className="rp-dot" cx={x} cy={y} r="4" /><text className="rp-key" x={x + 8} y={y + (low ? 16 : -8)} textAnchor={x > W - 40 ? "end" : "start"} dx={x > W - 40 ? -8 : 0}>{text}</text></>;

function DiskGraph({ change, about, end }: { change: Extract<Change, { what: "full" | "jump" }>; about: About; end: number }) {
  const { t } = useTranslation(), { line, used } = change, full = change.what === "full" ? change.full : null, days = line.length - 1, ahead = full === null ? 0 : Math.max(1, (full - end) / DAY);
  const scale = scaleOf([...line, used], full === null ? undefined : 100), x = (from: number) => LEFT + (from + days) / (days + ahead) * (W - LEFT - (full === null ? 6 : 0)), now = x(0);
  // Three dates have no room where the last two are close together.
  const close = full !== null && W - now < 96;
  return <svg viewBox={`0 0 ${W} 112`} role="img" aria-label={t(full === null ? "monitoring.report.graph.disk" : "monitoring.report.graph.full")}>
    <Grid {...scale} /><path className="rp-line" d={path(line, (i, value) => [x(i - days), scale.y(value)])} />
    {full !== null && <path className="rp-guess-line" d={`M${now} ${scale.y(used)}L${x(ahead)} ${scale.y(100)}`} />}
    <End x={now} y={scale.y(used)} text={used + "%"} low={full !== null || (line.at(-8) ?? used) > used} />
    <text x={LEFT} y="110">{day(end - days * DAY, about)}</text>{!close && <text x={full === null ? W : now} y="110" textAnchor={full === null ? "end" : "middle"}>{day(end - 1, about)}</text>}
    {full !== null && <text x={W} y="110" textAnchor="end">{t("monitoring.report.graph.guess", { date: day(full, about) })}</text>}
  </svg>;
}

function UsageGraph({ change, about }: { change: Extract<Change, { what: "usage" }>; about: About }) {
  const { t } = useTranslation(), { now, before } = change, scale = scaleOf([...now, ...before]), last = Math.max(now.length, before.length) - 1, x = (i: number) => LEFT + i / last * (W - LEFT);
  const days = daysIn(about).slice(0, -1), week = about.kind === "week", name = dated({ weekday: "narrow" }), number = dated({ day: "numeric" });
  // Each name stands at the end of its line, on the side where the other one is not.
  const tail = (values: (number | null)[]) => values.slice(-Math.ceil(values.length / 5)).filter(value => value !== null), above = change.mean > change.from;
  const high = tail(above ? now : before), low = tail(above ? before : now), up = high.length ? Math.max(9, scale.y(Math.max(...high)) - 6) : 9, floor = low.length ? scale.y(Math.max(...low)) : TOP + DEEP;
  const down = high.length && floor - scale.y(Math.min(...high)) > 26 ? floor - 6 : Math.min(TOP + DEEP + 6, (low.length ? scale.y(Math.min(...low)) : 0) + 14);
  return <svg viewBox={`0 0 ${W} 112`} role="img" aria-label={t("monitoring.report.graph." + about.kind)}>
    <Grid {...scale} /><path className="rp-old" d={path(before, (i, value) => [x(i), scale.y(value)])} /><path className="rp-line" d={path(now, (i, value) => [x(i), scale.y(value)])} />
    <text className="rp-key" x={W} y={above ? up : down} textAnchor="end">{t(week ? "monitoring.report.graph.thisWeek" : "monitoring.report.graph.thisMonth")}</text>
    <text x={W} y={above ? down : up} textAnchor="end">{t(week ? "monitoring.report.graph.lastWeek" : "monitoring.report.graph.lastMonth")}</text>
    {days.map((at, i) => week ? <text key={at} x={x((i + .5) * last / 7)} y="110" textAnchor="middle">{name(at, about)}</text> : i % 7 === 0 && <text key={at} x={x(i)} y="110" textAnchor={i ? "middle" : "start"}>{number(at, about).replace(/\D+$/, "")}</text>)}
  </svg>;
}

const STEPS = [5, 10, 15, 30, 60, 180, 360, 720, 1440, 2880, 10080].map(minutes => minutes * MINUTE);
/** Round times of the day there, as many as there is room for. */
function timesIn(from: number, to: number, zone: string) {
  const step = STEPS.find(one => (to - from) / one <= 4) ?? (to - from) / 4, found: number[] = [];
  for (let at = momentOf(dayAt(from, zone), 0, zone); at <= to; at += step) if (at >= from) found.push(at);
  return { step, found };
}
/** A letter of Hangul is about twice as wide as one of the Latin alphabet. */
function fit(text: string, room: number) {
  let used = 0;
  for (let i = 0; i < text.length; i++) { used += text.charCodeAt(i) > 0x2e80 ? 11.5 : 6.6; if (used > room) return text.slice(0, Math.max(1, i - 1)) + "…"; }
  return text;
}

function EventGraph({ change, about, end, event }: { change: Extract<Change, { what: "event" }>; about: About; end: number; event?: ReportEvent }) {
  const { t } = useTranslation(), hatch = useId(), rows = change.rows ?? [], left = 88, wide = W - left;
  const first = Math.min(...rows.map(row => row.from)), last = Math.max(...rows.map(row => row.to ?? end)), room = Math.max(10 * MINUTE, (last - first) * .4), from = first - room, to = Math.min(end, last + room), high = rows.length * 24 + 26;
  const x = (at: number) => left + Math.min(1, Math.max(0, (at - from) / (to - from))) * wide, y = (i: number) => 4 + i * 24, { step, found } = timesIn(from, to, about.zone);
  return <svg viewBox={`0 0 ${W} ${high}`} role="img" aria-label={t("monitoring.report.graph.event")}>
    <defs><pattern id={hatch} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M0 0V5" stroke="var(--fg-2)" strokeWidth="1.6" /></pattern></defs>
    {rows.map((row, i) => { const at = x(row.from), size = Math.max(3, x(row.to ?? end) - at); return <g key={i}>
      <text className="rp-name" x="0" y={y(i) + 11}>{fit(row.program && row.uid !== event?.uid ? `${row.name} ${row.program}` : row.name, left - 8)}</text><rect className="rp-on" x={left} y={y(i)} width={wide} height="14" rx="2" />
      {row.kind === "lost" ? <><rect className="rp-off" x={at} y={y(i)} width={size} height="14" /><rect x={at} y={y(i)} width={size} height="14" fill={`url(#${hatch})`} /></> : <rect className="rp-failed" x={at} y={y(i) + 15} width={size} height="3" />}
      {row.uid === event?.uid && event.boot && <path className="rp-boot" d={`M${x(event.boot)} ${y(i) - 2}v18`} />}</g>; })}
    {found.map(at => { const place = x(at); return <text key={at} x={place} y={high - 2} textAnchor={place < left + 12 ? "start" : place > W - 16 ? "end" : "middle"}>{(step >= DAY ? day : clock)(at, about)}</text>; })}
  </svg>;
}

function OftenGraph({ times, about }: { times: { from: number; to: number | null }[]; about: About }) {
  const { t } = useTranslation(), edges = daysIn(about), from = edges[0], to = edges.at(-1)!, x = (at: number) => (Math.min(at, to) - from) / (to - from) * W, week = about.kind === "week", name = dated({ weekday: "narrow" }), number = dated({ day: "numeric" });
  return <svg viewBox={`0 0 ${W} 46`} role="img" aria-label={t("monitoring.report.graph.often")}><rect className="rp-on" width={W} y="4" height="16" rx="2" />
    {times.map((one, i) => <rect className="rp-failed" key={i} x={Math.min(W - 2.5, x(one.from))} y="4" width={Math.max(2.5, x(one.to ?? to) - x(one.from))} height="16" />)}
    {edges.slice(0, -1).map((at, i) => week ? <text key={at} x={(x(at) + x(edges[i + 1])) / 2} y="40" textAnchor="middle">{name(at, about)}</text> : i % 7 === 0 && <text key={at} x={x(at)} y="40" textAnchor={i ? "middle" : "start"}>{number(at, about).replace(/\D+$/, "")}</text>)}</svg>;
}

/** Null where there is nothing to draw. */
export function graphOf(change: Change, about: About, end: number, event?: ReportEvent) {
  if (change.what === "full" || change.what === "jump") return <DiskGraph change={change} about={about} end={end} />;
  if (change.what === "usage") return <UsageGraph change={change} about={about} />;
  if (change.what === "event") return change.times ? <OftenGraph times={change.times} about={about} /> : change.rows?.length ? <EventGraph change={change} about={about} end={end} event={event} /> : null;
  return null;
}

/** The weeks of a month. Their values are read to those who cannot see them. */
export function Weeks({ values, up }: { values: (number | null)[]; up?: boolean }) {
  const each = 15;
  return <svg className="rp-weeks" data-up={up || undefined} width={values.length * each - 3} height="24" viewBox={`0 0 ${values.length * each - 3} 24`} role="img" aria-label={values.map(value => value === null ? "–" : value + "%").join(", ")}>
    {values.map((value, i) => { const high = value === null ? 0 : Math.max(2, value / 100 * 24); return <rect key={i} x={i * each} y={24 - high} width="12" height={high} rx="1.5" />; })}</svg>;
}
