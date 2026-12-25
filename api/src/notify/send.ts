// What the messengers share: how a message is sent, and what can go wrong.

export type Kind = "discord" | "telegram";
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
  | "rejected" | "limited" | "server" | "unreachable" | "timeout";
export type Failure = { ok: false; error: SendError; retryAfterMs?: number };
/** With `secret`, the messenger has moved the place. The next message goes there. */
export type Sent = { ok: true; secret?: string } | Failure;

/** Sends JSON and reads the answer. An error is not passed on, because it can quote the address. */
export async function post<T>(url: string | URL, body: object, headers: Record<string, string> = {}) {
  let response: Response;
  try {
    response = await fetch(url, { method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000), body: JSON.stringify(body),
      headers: { "Content-Type": "application/json", ...headers } });
  } catch (e) {
    return (e as Error).name === "TimeoutError" ? "timeout" : "unreachable";
  }
  return { status: response.status, headers: response.headers, answer: await response.json().catch(() => null) as T | null };
}

export function limited(seconds: number): Failure {
  return { ok: false, error: "limited", retryAfterMs: Number.isFinite(seconds) && seconds > 0 ? Math.min(Math.ceil(seconds * 1000), 3_600_000) : undefined };
}

export const short = (text: string, max: number) => text.length > max ? text.slice(0, max - 1) + "…" : text;
