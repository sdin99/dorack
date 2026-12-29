// Microsoft Teams: the webhook of a workflow that posts to one channel or chat.
// https://learn.microsoft.com/en-us/microsoftteams/platform/webhooks-and-connectors/how-to/add-incoming-webhook

import type { Lang } from "../lib/languages.js";
import { fit, rowsOf, type Notice } from "./message.js";
import { textsOf } from "./words/index.js";
import { limited, post, refusal, short, type Failure } from "./send.js";

/** The address of a workflow, or what is wrong with it. */
export function teamsWebhook(value: unknown): { url: string } | "workflow" | "retired" {
  if (typeof value !== "string" || value.length > 2000) return "workflow";
  let url: URL;
  try { url = new URL(value.trim()); } catch { return "workflow"; }
  // The connectors that these belong to were switched off in May 2026.
  if (/(?:^|\.)webhook\.office\.com$|^outlook\.office(?:365)?\.com$/.test(url.hostname)) return "retired";
  // Microsoft has moved the addresses before and does not say where they are. The signature is what lets us in.
  const known = /\.(?:api\.powerplatform\.com|logic\.azure\.com)$/.test(url.hostname) || !!url.searchParams.get("sig");
  url.hash = "";
  return url.protocol === "https:" && !url.username && !url.password && known ? { url: url.href } : "workflow";
}

const looks = { err: "attention", warn: "warning", ok: "good", info: "accent" };
// Names are shown as they are: a rich text block knows no Markdown.
const plain = (text: string, more = {}) => ({ type: "RichTextBlock", inlines: [{ type: "TextRun", text, ...more }] });

/** One outage each. A workflow takes 28 KB at a time. */
export function teamsMessage(notice: Notice, lang: Lang) {
  const { tone, title, at, line, lists, runbooks, url } = notice;
  const { said, expected } = rowsOf(notice, lang), first = (one: object, i: number) => i ? { ...one, spacing: "None" } : one;
  // Teams writes the time the way each reader's own device does, but only in a text block.
  const moment = new Date(at ?? 0).toISOString().replace(/\.\d+/, "");
  const linked = runbooks.filter(({ url }) => url), named = runbooks.filter(({ url }) => !url).map(({ title }) => short(title, 100));
  const open = (title: string, url: string) => ({ type: "Action.OpenUrl", title: short(title, 60), url });
  const actions = [...(url ? [open(textsOf(lang).open, url)] : []), ...linked.map(({ title, url }) => open(`${textsOf(lang).runbook}: ${title}`, url!))];
  const block = (title: string, text: string) => [plain(title, { weight: "Bolder" }), { ...plain(text), spacing: "None" }];
  const content = {
    $schema: "http://adaptivecards.io/schemas/adaptive-card.json", type: "AdaptiveCard", version: "1.2", msteams: { width: "Full" },
    body: [
      { type: "Container", style: looks[tone], bleed: true, items: [plain(short(title, 200), { weight: "Bolder", size: "Medium" })] },
      ...(said.length ? [...said.map(text => plain(text)).map(first), ...expected.map(text => plain(text, { isSubtle: true })).map(first)]
        : [{ type: "TextBlock", wrap: true, text: line.replace("{{time}}", `{{DATE(${moment}, SHORT)}} {{TIME(${moment})}}`) }]),
      ...lists.flatMap(({ title, names }) => {
        const { names: some, more } = fit(names, lang, 600);
        return block(title, [...some, more].filter(Boolean).join(", "));
      }),
      ...(named.length ? block(textsOf(lang).runbooks, named.join(", ")) : []),
    ],
    ...(actions.length ? { actions } : {}),
  };
  return { type: "message", attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", contentUrl: null, content }] };
}

/** A success means that the workflow was started. Whether it could post is only seen in Teams. */
export async function sendTeams(url: string, body: object): Promise<{ ok: true } | Failure> {
  const got = await post<{ error?: { code?: string } }>(url, body, { "User-Agent": "Dorack (https://dorack.dev)" });
  if (typeof got === "string") return { ok: false, error: got };
  const { status, headers, answer } = got;
  if (status >= 200 && status < 300) return { ok: true };
  if (status === 429) return limited(Number(headers.get("retry-after")));
  // Turned off or deleted. Its owner can turn it on again, so keep trying.
  const off = status === 404 || status === 410 || /NotEnabled|Disabled|WorkflowNotFound/i.test(String(answer?.error?.code ?? ""));
  return { ok: false, error: off ? "absent" : refusal(status) };
}
