// ntfy: a topic that phones subscribe to, on ntfy.sh or on a server of one's own.
// https://docs.ntfy.sh/publish/

import type { Lang } from "../lib/languages.js";
import { plainText, type Notice } from "./message.js";
import { textsOf } from "./words/index.js";
import { limited, post, refusal, short, webAddress, type Failure } from "./send.js";

export type NtfyTarget = { server: string; topic: string; token?: string };

export function topicName(value: unknown): string | null {
  const topic = typeof value === "string" ? value.trim() : "";
  return /^[A-Za-z0-9_-]{1,64}$/.test(topic) ? topic : null;
}

/** It goes into a header, so there is nothing in it that could end one. */
export function accessToken(value: unknown): string | null {
  const token = typeof value === "string" ? value.trim() : "";
  return /^[\x21-\x7e]{1,500}$/.test(token) ? token : null;
}

export function readNtfy(secret: string): NtfyTarget | null {
  try {
    const { server, topic, token } = JSON.parse(secret);
    const target = { server: webAddress(server), topic: topicName(topic), ...(token === undefined ? {} : { token: accessToken(token) }) };
    return target.server && target.topic && target.token !== null ? target as NtfyTarget : null;
  } catch { return null; }
}

// ntfy turns a longer message into a file.
const MAX_BYTES = 4096;
const looks = { err: { tags: ["red_circle"], priority: 4 }, warn: { tags: ["orange_circle"], priority: 3 }, ok: { tags: ["green_circle"], priority: 3 }, info: { priority: 3 } };

/** One outage each, because a notification opens one page. */
export function ntfyMessage({ topic }: Pick<NtfyTarget, "topic">, notice: Notice, lang: Lang) {
  const t = textsOf(lang), view = (label: string, url: string) => ({ action: "view", label: short(label, 40), url });
  // There is room for three buttons.
  const buttons = notice.runbooks.filter(({ url }) => url).slice(0, notice.url ? 2 : 3);
  const others = notice.runbooks.filter(runbook => !buttons.includes(runbook)).map(({ title }) => short(title, 100));
  const actions = [...(notice.url ? [view(t.open, notice.url)] : []), ...buttons.map(({ title, url }) => view(title, url!))];
  const write = (max: number) => [plainText(notice, lang, max), ...(others.length ? [`${t.runbooks}: ${others.join(", ")}`] : [])].filter(Boolean).join("\n");
  const message = [600, 300, 100].map(write).find(text => Buffer.byteLength(text) <= MAX_BYTES) ?? short(write(100), 1000);
  return { topic, title: short(notice.title, 200), message, ...looks[notice.tone],
    ...(notice.url ? { click: notice.url } : {}), ...(actions.length ? { actions } : {}) };
}

export async function sendNtfy({ server, token }: NtfyTarget, body: object): Promise<{ ok: true } | Failure> {
  // JSON goes to the root. The address of a topic would show it as text.
  const got = await post<{ id?: string; event?: string }>(server + "/", body, token ? { Authorization: "Bearer " + token } : {});
  if (typeof got === "string") return { ok: false, error: got };
  const { status, headers, answer } = got;
  if (status >= 200 && status < 300) return answer?.id && answer.event === "message" ? { ok: true } : { ok: false, error: "stranger" };
  if (status === 429) return limited(Number(headers.get("retry-after")));
  return { ok: false, error: status === 404 || status === 405 ? "stranger" : refusal(status) };
}
