// A report as the text of a runbook. Pure: node scripts/test-reports.mjs
import { eventName, eventNote, gapsText, moment, percent, periodName, signed, told, type About } from "../../../../api/src/usage/report-text.ts";
import { periodOf, type Report } from "../../../../api/src/usage/report-rules.ts";
import { textsOf } from "../../../../api/src/notify/words/index.ts";
import { plain } from "./record.ts";

const NAMES = 20, SERVERS = 60, EVENTS = 40;
export function reportRecord({ servers, changes, events, eventCount, deaf }: Report, about: About, { idOf, away, next }: { idOf: (uid: string) => string | undefined; away: (ms: number) => string; next: string }) {
  const { kind, lang } = about, t = textsOf(lang).report, row = (...cells: string[]) => "| " + cells.join(" | ") + " |";
  const { to } = periodOf(kind, about.day, about.zone);
  const lines = [`_${[t.names[kind], t.servers(servers.length)].join(" · ")}_`, "", `## ${t.changes}`];
  if (!changes.length) lines.push(t.nothing);
  for (const change of changes) {
    const { title, lines: more, cause } = told(change, { events }, about);
    lines.push(`- **${plain(title)}**`, ...more.map(line => "  - " + plain(line)), ...(cause ? [`  - ${t.cause}: ${plain(cause.text)} (${cause.sure ? t.sure : t.likely})`] : []));
  }
  lines.push("", `## ${t.usage}`, row(t.server, t.average(t.cpu), t.average(t.mem), t.disk, t.away), "| --- | ---: | ---: | ---: | ---: |");
  const level = (one: Report["servers"][number]["cpu"]) => one ? percent(one.mean) + (one.by ? ` (${signed(one.by)})` : "") : "–";
  for (const { name, cpu, mem, disk, away: gone } of servers.slice(0, SERVERS)) lines.push(row(plain(name), level(cpu), level(mem), disk ? `${percent(disk.used)}${disk.name ? " " + plain(disk.name) : ""}` : "–", gone ? away(gone) : t.never));
  if (servers.length > SERVERS) lines.push("", t.moreServers(servers.length - SERVERS));
  if (events.length) lines.push("", `## ${t.events}`, ...events.slice(0, EVENTS).map(event => `- ${moment(event.from, about)} ${plain(event.name)} ${plain(eventName(event, lang))}${[eventNote(event, lang, to), event.label && t[event.label]].filter(Boolean).map(one => " · " + plain(one as string)).join("")}`), ...(eventCount > EVENTS ? [`- +${eventCount - EVENTS}`] : []));
  const gaps = gapsText({ servers, deaf }, lang);
  if (gaps.length) lines.push("", ...gaps.map(plain));
  lines.push("", `## ${next}`, "- [ ] ");
  const nodeRefs = [...new Set([...changes.map(one => one.uid), ...events.map(one => one.uid)].flatMap(uid => idOf(uid) ?? []))].slice(0, NAMES);
  // It is read years later too.
  return { title: `${t.names[kind]} ${periodName(about, 0)}`, markdown: lines.join("\n") + "\n", nodeRefs };
}
