// Telegram: a bot that writes to one chat. https://core.telegram.org/bots/api

import type { Lang } from "../lib/languages.js";
import { fit, rowsOf, type Notice } from "./message.js";
import { textsOf } from "./words/index.js";
import { limited, post, short, type Failure, type Sent } from "./send.js";

export type Chat = { id: number; title: string; type: "private" | "group" | "channel" };
export type Target = { token: string; chat: Chat };

/** The token becomes a part of the address, so nothing else may be in it. */
export function botToken(value: unknown): string | null {
  const token = typeof value === "string" ? value.trim() : "";
  return /^\d{6,16}:[\w-]{30,60}$/.test(token) ? token : null;
}

/** A chat as people enter it: its number, or the public name of a group or channel. */
export function chatId(value: unknown): number | string | null {
  const id = typeof value === "string" ? value.trim() : "";
  if (/^@[A-Za-z]\w{3,31}$/.test(id)) return id;
  return /^-?[1-9]\d{0,15}$/.test(id) ? Number(id) : null;
}

const clean = (title: string) => short(title.replace(/[\u0000-\u001f\u007f]+/g, " ").trim(), 255);

/** Only `id` is needed. The rest is for the people who read the settings. */
export function chatOf(value: unknown): Chat | null {
  const { id, title, type } = (value ?? {}) as Partial<Record<keyof Chat, unknown>>;
  if (!Number.isSafeInteger(id) || id === 0) return null;
  return { id: id as number, title: typeof title === "string" && clean(title) || String(id),
    type: type === "private" || type === "group" || type === "channel" ? type : (id as number) > 0 ? "private" : "group" };
}

export function readTarget(secret: string): Target | null {
  try {
    const { token, chat } = JSON.parse(secret), target = { token: botToken(token), chat: chatOf(chat) };
    return target.token && target.chat ? target as Target : null;
  } catch { return null; }
}

type Answer = { ok?: boolean; result?: unknown; description?: string; parameters?: { retry_after?: number; migrate_to_chat_id?: number } };
type Result<T> = { ok: true; result: T } | Failure & { movedTo?: number };

async function call<T>(token: string, method: string, body: object): Promise<Result<T>> {
  const got = await post<Answer>(`https://api.telegram.org/bot${token}/${method}`, body);
  if (typeof got === "string") return { ok: false, error: got };
  const { status, answer } = got;
  if (answer?.ok) return { ok: true, result: answer.result as T };
  if (status === 429) return limited(Number(answer?.parameters?.retry_after ?? got.headers.get("retry-after")));
  // A token of the wrong shape is "not found", a replaced one "unauthorized".
  if (status === 401 || status === 404) return { ok: false, error: "token" };
  if (status === 403) return { ok: false, error: "blocked" };
  if (status === 409) return { ok: false, error: "busy" };
  if (status >= 500) return { ok: false, error: "server" };
  const why = answer?.description ?? "";
  return { ok: false, error: /chat not found/i.test(why) ? "chat" : /\brights\b/i.test(why) ? "blocked" : "rejected",
    movedTo: answer?.parameters?.migrate_to_chat_id };
}

/** The name of the bot, which also proves the token. */
export async function readBot(token: string): Promise<{ ok: true; username: string } | Failure> {
  const got = await call<{ username?: string }>(token, "getMe", {});
  if (!got.ok) return got;
  return /^\w{4,40}$/.test(got.result.username ?? "") ? { ok: true, username: got.result.username! } : { ok: false, error: "rejected" };
}

type TelegramChat = { id: number; type: string; title?: string; first_name?: string; last_name?: string };
const known = ({ id, type, title, first_name, last_name }: TelegramChat) =>
  chatOf({ id, title: title ?? [first_name, last_name].filter(Boolean).join(" "), type: type === "supergroup" ? "group" : type });

/** Null while nobody has opened the link with this code and pressed Start. */
export async function findChat(token: string, code: string): Promise<{ ok: true; chat: Chat | null } | Failure> {
  // Asking with an offset throws away everything before it. Only a bot with a long backlog needs that.
  for (let offset: number | undefined, page = 0; page < 10; page++) {
    const got = await call<{ update_id: number; message?: { text?: string; chat: TelegramChat } }[]>(token, "getUpdates", { offset, limit: 100 });
    if (!got.ok) return got;
    const found = got.result.find(({ message }) => /^\/start(?:@\w+)? (.+)$/.exec(message?.text ?? "")?.[1] === code);
    if (found) return { ok: true, chat: known(found.message!.chat) };
    if (got.result.length < 100) break;
    offset = got.result.at(-1)!.update_id + 1;
  }
  return { ok: true, chat: null };
}

export async function readChat(token: string, id: number | string): Promise<{ ok: true; chat: Chat | null } | Failure> {
  const got = await call<TelegramChat>(token, "getChat", { chat_id: id });
  return got.ok ? { ok: true, chat: known(got.result) } : got;
}

const plain = (text: string) => text.replace(/\s+/g, " ").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const link = (title: string, url?: string) => url ? `<a href="${plain(url)}">${plain(title)}</a>` : plain(title);
/** What people read of it. Telegram counts only that. */
export const wordsOf = (html: string) => html.replace(/<[^>]*>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
// There is no colour to tell them apart by.
const marks = { err: "🔴 ", warn: "🟠 ", ok: "🟢 ", info: "" };

function layout(notice: Notice, lang: Lang) {
  const at = new Date(notice.at ?? 0);
  // Telegram writes the time the way each reader's own device does. Older apps show the text inside.
  const time = `<tg-time unix="${Math.floor(at.getTime() / 1000)}" format="Dt">${at.toLocaleString(lang, { timeZone: "UTC", year: "numeric", month: "long",
    day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "short" })}</tg-time>`;
  const { said, expected } = rowsOf(notice, lang);
  const lines = [`${marks[notice.tone]}<b>${plain(short(notice.title, 256))}</b>`, ...(said.length ? [...said.map(plain), ...(expected.length ? ["", ...expected.map(plain)] : [])] : [plain(notice.line).replace("{{time}}", () => time)])];
  for (const { title, names } of notice.lists) {
    const { names: some, more } = fit(names, lang, 600);
    lines.push("", `<b>${plain(title)}</b>`, [...some.map(plain), more].filter(Boolean).join(", "));
  }
  if (notice.runbooks.length) lines.push("", `<b>${textsOf(lang).runbooks}</b>`, ...notice.runbooks.map(({ title, url }) => link(short(title, 100), url)));
  if (notice.url) lines.push("", link(textsOf(lang).open, notice.url));
  return lines.join("\n");
}

/** How many of the notices fit into one message, at least one. */
export function telegramMessage(notices: Notice[], lang: Lang) {
  let count = 1, html = layout(notices[0], lang);
  for (const notice of notices.slice(1, 5)) {
    const next = html + "\n\n──────────\n\n" + layout(notice, lang);
    if (wordsOf(next).length > 4096) break;
    html = next;
    count++;
  }
  return { count, html };
}

export async function sendTelegram({ token, chat }: Target, html: string): Promise<Sent> {
  let id = chat.id;
  const send = (message: object) => call(token, "sendMessage", { chat_id: id, link_preview_options: { is_disabled: true }, ...message });
  let got = await send({ text: html, parse_mode: "HTML" });
  // A group that grows gets a new number. It is the same chat.
  if (!got.ok && got.movedTo) {
    id = got.movedTo;
    got = await send({ text: html, parse_mode: "HTML" });
  }
  // An alert is worth more than its layout.
  if (!got.ok && got.error === "rejected") got = await send({ text: wordsOf(html) });
  if (!got.ok) return { ok: false, error: got.error, retryAfterMs: got.retryAfterMs };
  return id === chat.id ? { ok: true } : { ok: true, secret: JSON.stringify({ token, chat: { ...chat, id } }) };
}
