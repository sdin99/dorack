// A webhook: any program that takes JSON, such as n8n. The fields are described
// in the guide, so they only ever get more.

import type { Lang } from "../lib/languages.js";
import { plainText, type Notice } from "./message.js";
import { limited, post, refusal, type Failure } from "./send.js";

export type Header = { name: string; value: string };
export type WebhookTarget = { url: string; header?: Header };

export function webhookUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2000) return null;
  try {
    const url = new URL(value.trim());
    url.hash = "";
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

// These say how the request itself is sent.
const ours = /^(?:host|connection|keep-alive|content-.*|transfer-encoding|te|trailer|upgrade|expect|proxy-.*|user-agent|accept-encoding)$/i;
export const headerName = (value: unknown) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value.trim()) && !ours.test(value.trim()) ? value.trim() : null;
export const headerValue = (value: unknown) =>
  typeof value === "string" && /^[\x21-\x7e](?:[\x20-\x7e]{0,1998}[\x21-\x7e])?$/.test(value.trim()) ? value.trim() : null;

export function readWebhook(secret: string): WebhookTarget | null {
  try {
    const saved = JSON.parse(secret), url = webhookUrl(saved.url);
    if (!url || !saved.header) return url ? { url } : null;
    const name = headerName(saved.header.name), value = headerValue(saved.header.value);
    return name && value ? { url, header: { name, value } } : null;
  } catch { return null; }
}

const events = { err: "outage", warn: "disk_low", ok: "recovery", info: "test" };
const iso = (at: number | null) => at === null ? null : new Date(at).toISOString();
const named = (names: string[]) => names.map(name => ({ name }));

/** Every field is always there, also in a test, so a program can be set up with it. */
export function webhookBody(notice: Notice, lang: Lang) {
  const { id, tone, title, facts, runbooks, url } = notice;
  const { job } = facts, event = job ? tone === "ok" ? "job_recovered" : "job_" + job.problem : facts.disks && tone === "ok" ? "disk_recovered" : events[tone];
  return { event, id, title, text: plainText(notice, lang, 4000), node: facts.node, reason: facts.reason, since: iso(facts.since), recoveredAt: iso(facts.recoveredAt),
    others: named(facts.others), remaining: named(facts.remaining), runbooks: runbooks.map(({ title, url }) => ({ title, url: url ?? null })),
    disks: (facts.disks ?? []).map(disk => ({ ...disk, fullAt: iso(disk.fullAt) })), job: job ? { ...job, dueAt: iso(job.dueAt) } : null, url: url ?? null };
}

export async function sendWebhook({ url, header }: WebhookTarget, body: object): Promise<{ ok: true; status: number } | Failure> {
  const got = await post(url, body, { "User-Agent": "Dorack (https://dorack.dev)", ...(header ? { [header.name]: header.value } : {}) }, false);
  if (typeof got === "string") return { ok: false, error: got };
  const { status, headers } = got;
  if (status >= 200 && status < 300) return { ok: true, status };
  if (status === 429) return limited(Number(headers.get("retry-after")));
  // It may come back: n8n says so while a workflow is not published.
  return { ok: false, error: status === 404 || status === 410 ? "absent" : refusal(status) };
}
