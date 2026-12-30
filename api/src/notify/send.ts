// What the messengers share: how a message is sent, and what can go wrong.

const kinds = ["discord", "telegram", "slack", "teams", "ntfy", "mail", "webhook"] as const;
export type Kind = (typeof kinds)[number];
/** After going back to an older version, a channel of the newer one may still be saved. */
export const isKind = (value: unknown): value is Kind => kinds.includes(value as Kind);

/** What goes to a channel. Only a mail has the room for a report. */
export const GETS = ["alerts", "jobs", "disk", "week", "month"] as const;
export type Gets = (typeof GETS)[number];
export const isReport = (one: Gets) => one === "week" || one === "month";
export const canGet = (kind: string, one: Gets) => kind === "mail" || !isReport(one);
/** Outages alone, for whoever connected before there was a choice. */
export function getsOf({ kind, gets }: { kind: string; gets: Gets[] | null }): readonly Gets[] {
  const known = GETS.filter(one => gets?.includes(one) && canGet(kind, one));
  return known.length ? known : ["alerts"];
}
export type SendError =
  /** The address is gone or refuses. Discord blocks senders that keep trying, so wait for a new one. */
  | "gone"
  /** A forum needs the address of one post. */
  | "forum"
  /** The bot token is wrong or was replaced. */
  | "token"
  /** The bot may not write there, or there is no such chat. Both can be put right in Telegram. */
  | "blocked" | "chat"
  /** Another program reads the messages of this bot. */
  | "busy"
  /** The access token or header is missing or wrong. */
  | "denied"
  /** Something else than ntfy answers there. */
  | "stranger"
  /** Nobody takes webhooks at this address, at least not now. */
  | "absent"
  /** The channel is still there, but takes no messages. Its owner can bring it back. */
  | "archived"
  /** The address sends us on. A secret must not follow it to wherever that is. */
  | "moved"
  | "certificate"
  /** A mail server refuses the user or the password, the sender, or every reader. */
  | "login" | "from" | "recipient"
  /** The port and the way to encrypt do not go together. */
  | "tls"
  /** Microsoft 365 knows no such organization or app, refuses its secret, or lets it in no further. */
  | "tenant" | "app" | "appSecret" | "appExpired" | "signIn"
  /** The app may not send from this mailbox, or there is none. */
  | "permission" | "mailbox"
  /** No answer from Microsoft. Nobody has typed its addresses in, so the network is what to look at. */
  | "microsoft"
  | "rejected" | "limited" | "server" | "unreachable" | "timeout";
export type Failure = { ok: false; error: SendError; retryAfterMs?: number };
/** With `secret`, the messenger has moved the place. The next message goes there. */
export type Sent = { ok: true; secret?: string; status?: number } | Failure;

const MAX_ANSWER = 2_000_000;
async function read(response: Response, asText: boolean) {
  const reader = response.body?.getReader(), decoder = new TextDecoder();
  let text = "", size = 0;
  try {
    for (let part; reader && !(part = await reader.read()).done;) {
      if ((size += part.value.length) > MAX_ANSWER) return void reader.cancel().catch(() => {});
      text += decoder.decode(part.value, { stream: true });
    }
    text += decoder.decode();
    return asText ? text : JSON.parse(text);
  } catch { return null; }
}

/** Sends JSON, or a text as it is, and reads the answer as JSON, as a text, or not at all. An error is not passed on, because it can quote the address. */
export async function post<T>(url: string | URL, body: object | string, headers: Record<string, string> = {}, answers: boolean | "text" = true) {
  let response: Response;
  try {
    response = await fetch(url, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(10_000), body: typeof body === "string" ? body : JSON.stringify(body),
      headers: { "Content-Type": "application/json", ...headers } });
  } catch (e) {
    const { name, cause } = e as Error & { cause?: { code?: string } };
    return name === "TimeoutError" ? "timeout" : /CERT|UNABLE_TO/.test(cause?.code ?? "") ? "certificate" : "unreachable";
  }
  if (!answers) await response.body?.cancel().catch(() => {});
  return { status: response.status, headers: response.headers, answer: (answers && await read(response, answers === "text") || null) as T | null };
}

/** What a status means at an address that people type in themselves. */
export const refusal = (status: number): SendError =>
  status >= 500 ? "server" : status >= 300 && status < 400 ? "moved" : status === 401 || status === 403 ? "denied" : "rejected";

/** A server that lives at the root of its address. */
export function webAddress(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 300) return null;
  try {
    const url = new URL(value.trim());
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash ? url.origin : null;
  } catch { return null; }
}

export function limited(seconds: number): Failure {
  return { ok: false, error: "limited", retryAfterMs: Number.isFinite(seconds) && seconds > 0 ? Math.min(Math.ceil(seconds * 1000), 3_600_000) : undefined };
}

export const short = (text: string, max: number) => text.length > max ? text.slice(0, max - 1) + "…" : text;
