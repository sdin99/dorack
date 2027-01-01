// Email, sent with an account that somebody has at Gmail, at Microsoft 365 or on
// any other SMTP server. All mail connections share this one account.

import { createHash, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { createTransport } from "nodemailer";
import { microsoftApp, sendMicrosoft, type MicrosoftAccount } from "./microsoft.js";
import type { Lang } from "../lib/languages.js";
import { zoneOf } from "../lib/time-zone.js";
import { duration, fit, wordsFor, type Notice } from "./message.js";
import { textsOf } from "./words/index.js";
import { limited, short, type Failure, type SendError } from "./send.js";

export type Security = "starttls" | "tls" | "none";
/** Without a password, the server takes mail from anyone who can reach it. */
export type SmtpAccount = { address: string; host: string; port: number; security: Security; login?: { user: string; password: string } };
export type MailAccount = SmtpAccount | MicrosoftAccount;
export type MailPlace = { to: string[]; zone: string };
const MAX_READERS = 10;

// What HTML takes as an address. Quoted names and comments are also valid in a
// mail, but programs disagree about them, and then a mail goes somewhere else.
const label = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?", domain = `${label}(?:\\.${label})*`;
const addresses = new RegExp(`^[A-Za-z0-9.!#$%&'*+/=?^_\`{|}~-]{1,64}@${domain}$`), hosts = new RegExp(`^${domain}$`);
export function mailAddress(value: unknown): string | null {
  const address = typeof value === "string" ? value.trim() : "";
  return address.length <= 254 && addresses.test(address) ? address : null;
}

const line = (value: unknown, max: number) => typeof value === "string" && value.length <= max && /^[^\u0000-\u001f\u007f]+$/.test(value) ? value : null;

/** The account as it was entered, or which part of it is wrong. */
export function mailAccount(value: unknown): MailAccount | "sender" | "smtp" | "password" | Extract<ReturnType<typeof microsoftApp>, string> {
  const given = (value ?? {}) as Record<string, unknown>, { address: from, host, port, security, user, password } = given;
  const address = mailAddress(from), server = typeof host === "string" ? host.trim() : "";
  if (!address) return "sender";
  if (given.tenant !== undefined) {
    const app = microsoftApp(given);
    return typeof app === "string" ? app : { address, ...app };
  }
  if (server.length > 253 || !(isIP(server) || hosts.test(server)) || !Number.isInteger(port) || (port as number) < 1 || (port as number) > 65535
    || !["starttls", "tls", "none"].includes(security as string)) return "smtp";
  const account = { address, host: server, port: port as number, security: security as Security };
  const nobody = user === undefined || user === null || user === "";
  if (nobody && (password === undefined || password === null)) return account;
  const login = { user: nobody ? address : line(user, 254), password: line(password, 500) };
  return login.user && login.password ? { ...account, login: login as SmtpAccount["login"] } : "password";
}

export function readAccount(secret: string): MailAccount | null {
  try {
    const { login, ...saved } = JSON.parse(secret), account = mailAccount({ ...saved, ...login });
    return typeof account === "string" ? null : account;
  } catch { return null; }
}

/** The time zone comes from a browser. A mail looks the same to every reader. */
export function mailPlace({ to, zone }: { to?: unknown; zone?: unknown }): MailPlace | "to" | "zone" {
  const readers = Array.isArray(to) ? to.map(mailAddress) : [];
  if (!readers.length || readers.length > MAX_READERS || readers.includes(null)) return "to";
  // As it was given, so that a place that is saved already stays the same.
  return zoneOf(zone) ? { to: [...new Set(readers as string[])], zone: zone as string } : "zone";
}

export function readPlace(secret: string): MailPlace | null {
  try {
    const place = mailPlace(JSON.parse(secret));
    return typeof place === "string" ? null : place;
  } catch { return null; }
}

const colors = { err: "#d13438", warn: "#b7791f", ok: "#1f8a5b", info: "#175ec4" };

function moment(at: number, lang: Lang, timeZone: string) {
  const offset = new Intl.DateTimeFormat("en", { timeZone, timeZoneName: "shortOffset" }).formatToParts(at).find(part => part.type === "timeZoneName")!.value;
  return `${new Intl.DateTimeFormat(lang, { timeZone, dateStyle: "long", timeStyle: "short" }).format(at)} (${offset})`;
}

/** The font, and where lines break: between words in Korean, anywhere in Japanese and Chinese. */
export const typeOf = (lang: Lang) => lang === "ja" ? "word-break:normal;font-family:-apple-system,'Hiragino Sans','Yu Gothic UI',Meiryo,sans-serif;"
  : lang === "zh-CN" ? "word-break:normal;font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;"
  : "word-break:keep-all;font-family:-apple-system,'Segoe UI','Apple SD Gothic Neo','Malgun Gothic',sans-serif;";
export const escape = (text: string) => text.replace(/[&<>"']/g, sign => `&#${sign.charCodeAt(0)};`);
export const link = (text: string, url: string | undefined, style: string) => url ? `<a href="${escape(url)}" style="${style}">${escape(text)}</a>` : escape(text);

/** `about` makes the ID of the mail, and `of` that of the one it belongs to. */
export type Message = { brand: string; subject: string; text: string; html: string; about: { id: string; of?: string } | null };
type Entry = { title: string; url?: string };
export function mailMessage(notice: Notice, lang: Lang, zone: string, name?: string): Message {
  const { tone, line, facts, lists, runbooks, url } = notice, disks = notice.rows, texts = textsOf(lang), { mail: t, open, runbooks: help } = texts;
  const title = notice.title.replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim(), foot = t.foot(name);
  const rows: [string, Entry[]][] = notice.table ? notice.table.map(([label, value]) => [label, [{ title: typeof value === "number" ? moment(value, lang, zone) : value }]]) : disks ? disks.map(({ name, text, more }) => [name, [{ title: text }, ...(more ? [{ title: more }] : [])]]) : tone === "info" ? [] : facts.recoveredAt === null
    ? [[t.start, [{ title: moment(facts.since, lang, zone) }]], ...(facts.reason ? [[t.cause, [{ title: facts.reason.text }]] as [string, Entry[]]] : [])]
    : [[t.back, [{ title: moment(facts.recoveredAt, lang, zone) }]], [wordsFor(texts, facts.reason?.code).downLabel, [{ title: duration(facts.recoveredAt - facts.since, lang) }]]];
  for (const { title, names } of lists) {
    const { names: some, more } = fit(names, lang, 4000);
    rows.push([title, [{ title: [...some, more].filter(Boolean).join(", ") }]]);
  }
  if (runbooks.length) rows.push([help, runbooks]);

  const text = [title, "", ...(rows.length ? [] : [line]),
    ...rows.flatMap(([label, entries]) => entries.map(({ title, url }) => `${label}: ${title}${url ? `\n${url}` : ""}`)),
    ...(url ? ["", `${open}: ${url}`] : []), "", "-- ", foot].join("\n");
  // Mail programs drop style sheets, so every element carries its own.
  const cell = "padding:8px 0;border-top:1px solid #edf1f4;vertical-align:top;font-size:15px;line-height:1.6;overflow-wrap:anywhere;";
  const html = `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escape(title)}</title></head>
<body style="margin:0;padding:24px;background:#ffffff;color:#17212b;${typeOf(lang)}">
<div style="max-width:600px;"><div style="width:44px;height:5px;border-radius:3px;background:${colors[tone]};"></div>
<h1 style="margin:14px 0 12px;font-size:20px;line-height:1.4;overflow-wrap:anywhere;">${escape(title)}</h1>
${rows.length ? `<table role="presentation" width="100%" style="border-collapse:collapse;">${rows.map(([label, entries]) =>
    `<tr><td width="34%" style="${cell}padding-right:14px;color:#5b6771;">${escape(label)}</td><td style="${cell}">${entries.map(({ title, url }) => link(title, url, "color:#175ec4;")).join("<br>")}</td></tr>`).join("\n")}</table>`
    : `<p style="margin:0;font-size:15px;line-height:1.6;">${escape(line)}</p>`}
${url ? `<p style="margin:20px 0 4px;">${link(open, url, "display:inline-block;padding:10px 18px;border-radius:8px;background:#175ec4;color:#ffffff;font-size:15px;font-weight:600;text-decoration:none;")}</p>` : ""}
<p style="margin:20px 0 0;padding-top:12px;border-top:1px solid #edf1f4;font-size:13px;line-height:1.6;color:#66727d;">${escape(foot)}</p></div></body></html>`;
  const failure = notice.id + ".failure";
  return { brand: t.brand, subject: `[${t.brand}] ${short(title, 200)}`, text, html, about: tone === "info" ? null : tone === "ok" ? { id: (notice.own ?? notice.id) + ".recovery", of: failure } : { id: failure } };
}

/** What the server said, or what kept us from talking to it. The words are not passed on, because they can quote an address. */
export function mailProblem(e: unknown): Failure {
  const { code, command = "", responseCode = 0, response = "", message = "" } = (e ?? {}) as Partial<Record<"code" | "command" | "response" | "message", string>> & { responseCode?: number };
  const failed = (error: SendError, retryAfterMs?: number): Failure => ({ ok: false, error, ...(retryAfterMs ? { retryAfterMs } : {}) });
  if (code === "ETLS") return failed("tls");
  if (/\b[45]\.4\.5\b|\b4\.7\.28\b|limit exceeded|too many/i.test(response)) return limited(3600);
  if (responseCode >= 400 && responseCode < 500) return failed("server");
  // Servers lock people out who keep trying with a wrong password.
  if (code === "EAUTH" || [530, 534, 535].includes(responseCode)) return failed("login", 30 * 60_000);
  if (responseCode >= 500) return failed(command.startsWith("RCPT") ? "recipient" : command.startsWith("MAIL") ? "from" : "rejected");
  if (code === "ETIMEDOUT") return failed("timeout");
  if (/certificate|altnames|self.signed/i.test(message)) return failed("certificate");
  if (/wrong version number|ssl3_|tlsv1|packet length|EPROTO/i.test(message)) return failed("tls");
  return failed(code === "EENVELOPE" || code === "EMESSAGE" ? "rejected" : "unreachable");
}

const sealed = { disableFileAccess: true, disableUrlAccess: true };
/** The mail as nodemailer takes it. */
function letter(address: string, { to }: MailPlace, { brand, about, ...content }: Message) {
  // The same mail has the same ID, so one that is sent again is not shown twice.
  // The recovery names the failure, and mail programs put them together.
  const own = createHash("sha256").update(to.join("\n") + brand).digest("hex").slice(0, 16);
  const idOf = (what: string) => `<dorack.${what}.${own}@${address.split("@")[1]}>`;
  const first = about?.of && idOf(about.of);
  return { ...content, from: { name: brand, address }, to: to.map(address => ({ name: "", address })), envelope: { from: address, to },
    messageId: idOf(about?.id ?? randomUUID()), ...(first ? { inReplyTo: first, references: first } : {}),
    headers: { "Auto-Submitted": "auto-generated" } };
}

export async function sendMail(account: MailAccount, place: MailPlace, message: Message): Promise<{ ok: true; refused?: string[] } | Failure> {
  const { to } = place, mail = letter(account.address, place, message);
  if ("tenant" in account) {
    const written = await createTransport({ streamTransport: true, buffer: true, newline: "windows", ...sealed }).sendMail(mail);
    return sendMicrosoft(account, written.message as Buffer);
  }
  const { host, port, security, login } = account, limit = 10_000;
  const transport = createTransport({ host, port, secure: security === "tls", requireTLS: security === "starttls", ignoreTLS: security === "none",
    auth: login && { user: login.user, pass: login.password }, connectionTimeout: limit, greetingTimeout: limit, socketTimeout: limit, dnsTimeout: limit, ...sealed });
  try {
    const { rejected } = await transport.sendMail(mail);
    // Some readers have it, so sending it again would only repeat it for them.
    const refused = rejected.map(one => one.toLowerCase());
    return { ok: true, ...(refused.length ? { refused: to.filter(one => refused.includes(one.toLowerCase())) } : {}) };
  } catch (e) {
    return mailProblem(e);
  } finally {
    transport.close();
  }
}
