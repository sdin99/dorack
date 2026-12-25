// Mail from a mailbox at Microsoft 365. Dorack signs in as an app of the
// organization, because Exchange Online is giving up passwords for SMTP.

import { limited, post, type Failure, type SendError } from "./send.js";

/** `expires` is the last day of the client secret. Microsoft does not tell it to the app, so somebody types it in. */
export type MicrosoftAccount = { address: string; tenant: string; client: string; clientSecret: string; expires: string };

const guid = (value: unknown) => typeof value === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value.trim()) ? value.trim().toLowerCase() : null;
function day(value: unknown) {
  const at = typeof value === "string" && /^20\d\d-\d\d-\d\d$/.test(value) ? new Date(value + "T00:00:00Z") : null;
  return at && !Number.isNaN(at.getTime()) && at.toISOString().startsWith(value as string) ? value as string : null;
}

/** The part of an account that belongs to Microsoft, or which field of it is wrong. */
export function microsoftApp(value: Record<string, unknown>): Omit<MicrosoftAccount, "address"> | "tenant" | "app" | "appSecret" | "expires" {
  const tenant = guid(value.tenant), client = guid(value.client), expires = day(value.expires);
  const clientSecret = typeof value.clientSecret === "string" ? value.clientSecret.trim() : "";
  if (!tenant) return "tenant";
  if (!client) return "app";
  if (!/^[\x21-\x7e]{1,500}$/.test(clientSecret)) return "appSecret";
  return expires ? { tenant, client, clientSecret, expires } : "expires";
}

const failed = (error: SendError, retryAfterMs?: number): Failure => ({ ok: false, error, ...(retryAfterMs ? { retryAfterMs } : {}) });
const unanswered = (why: "timeout" | "certificate" | "unreachable") => failed(why === "certificate" ? why : "microsoft");
// Somebody has to put these right, so asking again every few seconds is no use.
const PATIENCE_MS = 30 * 60_000;

/** Why Microsoft gives no token. It says that the numbers may change, so anything else is a refused sign-in. */
export function signInProblem(status: number, codes: unknown, retryAfter: string | null): Failure {
  if (status === 429) return limited(Number(retryAfter));
  if (status >= 500) return failed("server");
  const is = (...some: number[]) => Array.isArray(codes) && codes.some(code => some.includes(code));
  return failed(is(7000222) ? "appExpired" : is(7000215) ? "appSecret" : is(700016, 7000112) ? "app" : is(90002, 900021, 900023) ? "tenant" : "signIn", PATIENCE_MS);
}

/** What Graph says about a mail that it does not take. */
export function graphProblem(status: number, code: unknown, retryAfter: string | null): Failure {
  if (status === 429) return limited(Number(retryAfter));
  if (status >= 500) return failed("server");
  if (status === 401) return failed("signIn");
  // It can take two hours until a permission works, so keep trying as after any other failure.
  if (status === 403) return failed("permission");
  if (status === 404) return failed("mailbox", PATIENCE_MS);
  return failed(code === "ErrorInvalidRecipients" ? "recipient" : "rejected");
}

// One token serves every mail for about an hour. There is only one account.
type Token = { ok: true; token: string; until: number } | Failure;
type Held = { of: string; until: number; got: Promise<Token> };
let held: Held | null = null;

async function signIn({ tenant, client, clientSecret }: MicrosoftAccount): Promise<Token> {
  const form = new URLSearchParams({ client_id: client, client_secret: clientSecret, scope: "https://graph.microsoft.com/.default", grant_type: "client_credentials" });
  const got = await post<{ access_token?: unknown; expires_in?: unknown; error_codes?: unknown }>(
    `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, form.toString(), { "Content-Type": "application/x-www-form-urlencoded" });
  if (typeof got === "string") return unanswered(got);
  const { status, headers, answer } = got, token = answer?.access_token;
  if (status !== 200 || typeof token !== "string") return status === 200 ? failed("signIn") : signInProblem(status, answer?.error_codes, headers.get("retry-after"));
  return { ok: true, token, until: Date.now() + (Number(answer!.expires_in) || 0) * 1000 - 60_000 };
}

function tokenFor(account: MicrosoftAccount): Promise<Token> {
  const of = [account.tenant, account.client, account.clientSecret].join("\n");
  if (held?.of === of && held.until > Date.now()) return held.got;
  // Connections that send at the same moment wait for one answer. A failure is not kept.
  const mine: Held = { of, until: Infinity, got: signIn(account).then(got => {
    if (got.ok) mine.until = got.until;
    else if (held === mine) held = null;
    return got;
  }) };
  held = mine;
  return mine.got;
}

/** Takes a whole mail as it would go over SMTP. A success means that Microsoft has accepted it. */
export async function sendMicrosoft(account: MicrosoftAccount, mail: Buffer): Promise<{ ok: true } | Failure> {
  const signed = await tokenFor(account);
  if (!signed.ok) return signed;
  const got = await post<{ error?: { code?: unknown } }>(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(account.address)}/sendMail`,
    mail.toString("base64"), { "Content-Type": "text/plain", Authorization: `Bearer ${signed.token}` });
  if (typeof got === "string") return unanswered(got);
  if (got.status >= 200 && got.status < 300) return { ok: true };
  // The next try starts with a new token.
  if (got.status === 401) held = null;
  return graphProblem(got.status, got.answer?.error?.code, got.headers.get("retry-after"));
}
