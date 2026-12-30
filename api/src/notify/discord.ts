// Discord: a webhook of one channel. https://docs.discord.com/developers/resources/webhook

import type { Lang } from "../lib/languages.js";
import { fit, rowsOf, type Notice } from "./message.js";
import { textsOf } from "./words/index.js";
import { limited, post, short, type Sent } from "./send.js";

/** The canonical address, or null when it is no Discord webhook. */
export function discordWebhook(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 500) return null;
  let url: URL;
  try { url = new URL(value.trim()); } catch { return null; }
  const path = url.pathname.match(/^\/api\/(?:v\d+\/)?webhooks\/(\d{15,25})\/([\w-]{30,200})\/?$/);
  if (url.protocol !== "https:" || url.port || url.username || url.password || !path
    || !/^(?:(?:ptb|canary)\.)?discord(?:app)?\.com$/.test(url.hostname)) return null;
  const thread = url.searchParams.get("thread_id");
  if (thread !== null && !/^\d{15,25}$/.test(thread)) return null;
  return `https://discord.com/api/v10/webhooks/${path[1]}/${path[2]}` + (thread ? "?thread_id=" + thread : "");
}

const plain = (text: string) => text.replace(/\s+/g, " ").replace(/[\\*_~`|>#[\]()<@:]/g, "\\$&").replace(/^([-+]|\d+\.)/, "\\$1");
const link = (title: string, url?: string) => url ? `[${plain(title)}](${url.replace(/\(/g, "%28").replace(/\)/g, "%29")})` : plain(title);
const colors = { err: 0xd93f3f, warn: 0xe8a33d, ok: 0x2e9e5b, info: 0x4f7cff };

function embed(notice: Notice, lang: Lang) {
  // Discord writes the time the way each reader's own device does.
  const { said, expected } = rowsOf(notice, lang);
  const lines = said.length ? [...said.map(plain), ...(expected.length ? ["", ...expected.map(plain)] : [])] : [notice.line.replace("{{time}}", `<t:${Math.floor((notice.at ?? 0) / 1000)}:f>`)];
  for (const { title, names } of notice.lists) {
    const { names: some, more } = fit(names, lang, 600);
    lines.push("", `**${title}**`, [...some.map(plain), more].filter(Boolean).join(", "));
  }
  if (notice.runbooks.length) lines.push("", `**${textsOf(lang).runbooks}**`,
    ...notice.runbooks.map(({ title, url }) => link(short(title, 100), url)));
  if (notice.url) lines.push("", link(textsOf(lang).open, notice.url));
  return { title: short(plain(notice.title), 256), description: lines.join("\n"), color: colors[notice.tone] };
}

/** How many of the notices fit into one message, at least one. */
export function discordMessage(notices: Notice[], lang: Lang) {
  const embeds: ReturnType<typeof embed>[] = [];
  let size = 0;
  for (const notice of notices.slice(0, 10)) {
    const next = embed(notice, lang);
    size += next.title.length + next.description.length;
    if (embeds.length && size > 6000) break;
    embeds.push(next);
  }
  // Nobody is called by a node named "@everyone".
  return { count: embeds.length, body: { embeds, allowed_mentions: { parse: [] } } };
}

export async function sendDiscord(address: string, body: object): Promise<Sent> {
  const url = new URL(address);
  url.searchParams.set("wait", "true");
  const got = await post<{ code?: number; retry_after?: number }>(url, body, { "User-Agent": "DiscordBot (https://dorack.dev, 1)" });
  if (typeof got === "string") return { ok: false, error: got };
  const { status, headers, answer } = got;
  if (status >= 200 && status < 300) return { ok: true };
  if (status === 429) return limited(Number(answer?.retry_after ?? headers.get("retry-after")));
  if (answer?.code === 220001) return { ok: false, error: "forum" };
  if ([401, 403, 404].includes(status)) return { ok: false, error: "gone" };
  return { ok: false, error: status >= 500 ? "server" : "rejected" };
}
