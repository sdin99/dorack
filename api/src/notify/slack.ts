// Slack: an incoming webhook of an app that people make in their own workspace.
// https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks

import type { Lang } from "../lib/languages.js";
import { fit, rowsOf, type Notice } from "./message.js";
import { textsOf } from "./words/index.js";
import { limited, post, refusal, short, type Failure, type SendError } from "./send.js";

/** The canonical address of a webhook, or what is wrong with it. */
export function slackWebhook(value: unknown): { url: string } | "address" | "workflow" {
  if (typeof value !== "string" || value.length > 500) return "address";
  let url: URL;
  try { url = new URL(value.trim()); } catch { return "address"; }
  if (url.protocol !== "https:" || url.port || url.username || url.password || !/^hooks\.slack(?:-gov)?\.com$/.test(url.hostname)) return "address";
  // A workflow is started at the same server, but takes its own fields and no message.
  if (/^\/(?:triggers|workflows)\//.test(url.pathname)) return "workflow";
  const path = url.pathname.match(/^\/services(?:\/[A-Za-z0-9]{6,100}){3}(?=\/?$)/);
  return path ? { url: url.origin + path[0] } : "address";
}

const escaped = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** Slack refuses a message with a text that is too long, and counts it as it is sent. */
function within(text: string, max: number) {
  let kept = max;
  while (escaped(short(text, kept)).length > max) kept--;
  return escaped(short(text, kept));
}
// A name stands where nothing is read as formatting: no bold, no emoji, no mention of a whole channel.
const plain = (text: string) => ({ type: "section", text: { type: "plain_text", text: within(text, 3000), emoji: false } });
// Only for our own words, and for links.
const marked = (text: string) => ({ type: "section", text: { type: "mrkdwn", text, verbatim: true } });
const link = (title: string, url?: string) => url ? `<${escaped(url).replace(/\|/g, "%7C")}|${within(title, 100)}>` : within(title, 100);
const colors = { err: "#d93f3f", warn: "#e8a33d", ok: "#2e9e5b", info: "#4f7cff" };

/** One notice each: the color belongs to a whole attachment, and a phone shows only one text. */
export function slackMessage(notice: Notice, lang: Lang) {
  const { tone, title, at = 0, line, lists, runbooks, url } = notice, { said, expected } = rowsOf(notice, lang), texts = textsOf(lang);
  // Slack writes the time for each reader. The other one is for apps too old to do that.
  const time = `<!date^${Math.floor(at / 1000)}^{date_short_pretty} {time}|${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC>`;
  const blocks = [
    ...(said.length ? [said, expected].filter(rows => rows.length).map(rows => plain(rows.join("\n"))) : [marked(escaped(line).replace("{{time}}", () => time))]),
    ...lists.flatMap(({ title, names }) => {
      const { names: some, more } = fit(names, lang, 600);
      return [marked(`*${escaped(title)}*`), plain([...some, more].filter(Boolean).join(", "))];
    }),
    ...(runbooks.length ? [marked([`*${texts.runbooks}*`, ...runbooks.map(({ title, url }) => link(title, url))].join("\n"))] : []),
    ...(url ? [marked(link(texts.open, url))] : []),
  ];
  // The text is what a notification says. Without the two flags, Slack would open the address of Dorack to preview it.
  return { text: within(title, 300), unfurl_links: false, unfurl_media: false,
    blocks: [{ type: "header", text: { type: "plain_text", text: within(title, 150), emoji: false } }], attachments: [{ color: colors[tone], blocks }] };
}

// Slack says what is wrong in a word. The channel and the rule of an admin can be put right there, so these go on.
const problems: Record<string, SendError> = { channel_is_archived: "archived", action_prohibited: "denied", posting_to_general_channel_denied: "denied" };
const lost = /^(?:no_(?:active_hooks|service|service_id|team)|invalid_token|team_disabled|(?:channel|user)_not_found)$/;

export async function sendSlack(url: string, body: object): Promise<{ ok: true } | Failure> {
  const got = await post<string>(url, body, { "User-Agent": "Dorack (https://dorack.dev)" }, "text");
  if (typeof got === "string") return { ok: false, error: got };
  const { status, headers, answer } = got, word = answer?.trim() ?? "";
  if (status >= 200 && status < 300) return { ok: true };
  if (status === 429) return limited(Number(headers.get("retry-after")));
  if (Object.hasOwn(problems, word)) return { ok: false, error: problems[word] };
  return { ok: false, error: lost.test(word) || status === 404 || status === 410 ? "gone" : refusal(status) };
}
