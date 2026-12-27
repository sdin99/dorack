// A report as an email. Pure. It says what matters and links to the rest: no
// pictures, no addresses of servers and no names of processes, because a mail
// goes further than the page it comes from.

import type { ReportEvent, Report } from "../usage/report-rules.js";
import { SHOWN } from "../usage/report-rules.js";
import { gapsText, percent, periodName, signed, told, type About } from "../usage/report-text.js";
import { escape, FONT, link, type Message } from "./mail.js";
import { short } from "./send.js";
import { textsOf } from "./words/index.js";

const SERVERS = 20, NAME = 120, BIG = 10, HIGH = 85;
const RULE = "border-top:1px solid #e3e8ed;", GREY = "#5b6771", TABLE = 'width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;';
const heading = (text: string, above: number) => `<h2 style="margin:${above}px 0 8px;font-size:15px;line-height:1.5;">${escape(text)}</h2>`;
const bar = (value: number) => `<table role="presentation" ${TABLE}margin-top:9px;"><tr><td width="${value}%" height="8" style="height:8px;font-size:0;line-height:0;background:#155cc5;border-radius:4px${value < 100 ? " 0 0 4px" : ""};">&nbsp;</td>${
  value < 100 ? `<td height="8" style="height:8px;font-size:0;line-height:0;background:#dfe6ee;border-radius:0 4px 4px 0;">&nbsp;</td>` : ""}</tr></table>`;
// What all cells share is said once for the row. A mail should stay small.
const ROW = '<tr style="font-size:14px;line-height:1.5;text-align:right;white-space:nowrap;">';
const cell = (html: string, extra = "") => `<td style="padding:8px 0 8px 10px;${RULE}${extra}">${html}</td>`;

/** `id` is the same for the same mail, so that one that is sent again is not shown twice. */
export function reportMail(report: Report, about: About, { id, name, url, madeAt }: { id: string; name: string; url?: string; madeAt: number }): Message {
  const { kind, lang } = about, { servers, changes, events, eventCount } = report, texts = textsOf(lang), { report: t, mail } = texts, foot = mail.foot(name);
  const title = periodName(about, madeAt), over = [t.names[kind], t.servers(servers.length)].join(" · "), gaps = gapsText(report, lang);
  const items = changes.slice(0, SHOWN).map(change => {
    const { title, lines, cause } = told(change, report, about, false);
    return { title, lines: [lines.join(" "), cause ? `${t.cause}: ${cause.text} (${cause.sure ? t.sure : t.likely})` : ""].filter(Boolean), used: change.what === "full" || change.what === "jump" ? Math.min(100, Math.max(1, change.used)) : null };
  });
  const rows = servers.slice(0, SERVERS).map(({ name, cpu, mem, disk }) => ({ name: short(name, NAME), levels: [cpu, mem].map(level => ({ text: level ? percent(level.mean) : "–", by: level?.by && Math.abs(level.by) >= BIG ? signed(level.by) : "" })),
    disk: { text: disk ? percent(disk.used) : "–", high: (disk?.used ?? 0) >= HIGH } }));
  const rest = { changes: changes.length - items.length, servers: servers.length - rows.length };
  // Where not all of them are listed, nobody can tell how many there were of each kind.
  const kinds = eventCount > events.length ? [] : [...events.reduce((all, { kind }) => all.set(kind, (all.get(kind) ?? 0) + 1), new Map<ReportEvent["kind"], number>())].sort((a, b) => b[1] - a[1]).map(([kind, n]) => `${t.what[kind]} ${n}`);
  const heads = [t.server, t.average(t.cpu), t.average(t.mem), t.disk];

  const text = [title, over, "", changes.length ? t.changed(changes.length) : t.nothing, ...items.flatMap(({ title, lines }) => ["", "* " + title, ...lines.map(line => "  " + line)]), ...(rest.changes > 0 ? ["", t.more(rest.changes)] : []),
    ...(rows.length ? ["", t.usage, ...rows.map(({ name, levels, disk }) => `- ${name}: ${[...levels, disk].map((one, i) => `${heads[i + 1]} ${one.text}${"by" in one && one.by ? ` (${one.by})` : ""}`).join(", ")}`), ...(rest.servers > 0 ? [t.moreServers(rest.servers)] : [])] : []),
    ...(eventCount ? ["", [t.happened(eventCount), kinds.join(", ")].filter(Boolean).join(" · ")] : []), ...(gaps.length ? ["", ...gaps] : []), ...(url ? ["", `${t.open}: ${url}`] : []), "", "-- ", foot].join("\n");
  const html = `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escape(`${t.names[kind]} ${title}`)}</title></head>
<body style="margin:0;padding:24px;background:#ffffff;color:#17212b;word-break:keep-all;font-family:${FONT};"><div style="max-width:600px;overflow-wrap:anywhere;">
<div style="font-size:14px;color:${GREY};">${escape(over)}</div><h1 style="margin:2px 0 22px;font-size:22px;line-height:1.4;">${escape(title)}</h1>
${changes.length ? `${heading(t.changed(changes.length), 0)}<table role="presentation" ${TABLE}">
${items.map(({ title, lines, used }) => `<tr><td style="padding:14px 0;${RULE}"><div style="font-size:16px;font-weight:700;line-height:1.5;">${escape(title)}</div>${lines.length ? `<div style="margin-top:3px;font-size:14px;line-height:1.65;color:#3d4a56;">${lines.map(escape).join("<br>")}</div>` : ""}${used === null ? "" : bar(used)}</td></tr>`).join("\n")}</table>`
    : `<p style="margin:0;font-size:15px;line-height:1.6;">${escape(t.nothing)}</p>`}${rest.changes > 0 ? `<p style="margin:4px 0 0;font-size:14px;color:${GREY};">${escape(t.more(rest.changes))}</p>` : ""}
${rows.length ? `${heading(t.usage, 26)}<table ${TABLE}"><tr>${heads.map((name, i) => `<th style="padding:6px 0 6px ${i ? 10 : 0}px;font-size:13px;font-weight:400;color:${GREY};text-align:${i ? "right" : "left"};">${escape(name)}</th>`).join("")}</tr>
${rows.map(({ name, levels, disk }) => `${ROW}${cell(escape(name), "padding-left:0;text-align:left;font-weight:600;white-space:normal;")}${levels.map(({ text, by }) => cell(text + (by && ` <span style="font-weight:400;color:${GREY};">(${by})</span>`), by && "font-weight:700;")).join("")}${cell(disk.text, disk.high ? "font-weight:700;" : "")}</tr>`).join("\n")}</table>` : ""}${
    rest.servers > 0 ? `<p style="margin:10px 0 0;font-size:14px;color:${GREY};">${escape(t.moreServers(rest.servers))}</p>` : ""}
${eventCount ? `<p style="margin:26px 0 0;font-size:14px;line-height:1.65;"><b>${escape(t.happened(eventCount))}</b>${kinds.length ? " · " + escape(kinds.join(", ")) : ""}</p>` : ""}
${gaps.length ? `<p style="margin:14px 0 0;font-size:13px;line-height:1.65;color:${GREY};">${escape(gaps.join(" "))}</p>` : ""}
${url ? `<p style="margin:20px 0 4px;">${link(t.open, url, "display:inline-block;padding:10px 18px;border-radius:8px;background:#175ec4;color:#ffffff;font-size:15px;font-weight:600;text-decoration:none;")}</p>` : ""}
<p style="margin:22px 0 0;padding-top:12px;${RULE}font-size:13px;line-height:1.6;color:#66727d;">${escape(foot)}</p></div></body></html>`;
  return { brand: mail.brand, subject: `[${mail.brand}] ${t.names[kind]} ${title}: ${changes.length ? t.changed(changes.length) : t.nothing.replace(/\.$/, "")}`, text, html, about: { id } };
}
