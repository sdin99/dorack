// One signal to the service that notices when Dorack stops (pulse.ts), and what
// came back. https://healthchecks.io/docs/http_api/ and the push monitors of
// Uptime Kuma answer differently to an address that they do not know.

import { limited, refusal, type Failure } from "./send.js";

const MAX_ANSWER = 10_000;
async function wordsOf(response: Response) {
  const reader = response.body?.getReader(), decoder = new TextDecoder();
  let text = "";
  try {
    for (let part; reader && text.length < MAX_ANSWER && !(part = await reader.read()).done;) text += decoder.decode(part.value, { stream: true });
    await reader?.cancel().catch(() => {});
  } catch { /* It has answered, and that is what counts. */ }
  return text;
}
/** Healthchecks says OK to an address it does not know, and tells so only in words. */
const isUnknown = (text: string) => /\bnot found\b/i.test(text) || /"ok"\s*:\s*false/.test(text);

export async function sendPulse(address: string): Promise<{ ok: true } | Failure> {
  let response: Response;
  try {
    response = await fetch(address, { redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { "User-Agent": "Dorack (https://dorack.dev)" } });
  } catch (e) {
    const { name, cause } = e as Error & { cause?: { code?: string } };
    return { ok: false, error: name === "TimeoutError" ? "timeout" : /CERT|UNABLE_TO/.test(cause?.code ?? "") ? "certificate" : "unreachable" };
  }
  const { status, headers } = response, text = await wordsOf(response);
  if (status === 429) return limited(Number(headers.get("retry-after")));
  if (status === 404 || status === 410 || status < 300 && isUnknown(text)) return { ok: false, error: "absent" };
  return status >= 200 && status < 300 ? { ok: true } : { ok: false, error: refusal(status) };
}
