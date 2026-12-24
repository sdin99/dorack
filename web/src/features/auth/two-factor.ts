export interface TwoFactorState { enabledAt: string | null; codesLeft: number; codesTotal: number; available: boolean }

export class TwoFactorError extends Error {
  constructor(readonly code: string, readonly minutes?: number) { super(code); }
}

export async function fetchTwoFactor(): Promise<TwoFactorState> {
  const r = await fetch("/api/auth/two-factor", { credentials: "include" });
  if (!r.ok) throw new TwoFactorError("unreachable");
  return r.json();
}

export async function twoFactor<T = { ok: true }>(action: string, body: object): Promise<T> {
  const r = await fetch("/api/auth/two-factor/" + action, {
    method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }).catch(() => null);
  const answer = await r?.json().catch(() => null);
  if (!r?.ok) throw new TwoFactorError(answer?.error ?? "unreachable", answer?.minutes);
  return answer;
}

const known = ["code_invalid", "code_used", "code_limited", "code_unreadable", "recovery_invalid",
  "password", "limited", "clock", "expired"];
/** The translation for an error, for either screen that asks for a code. */
export const errorKey = (code: string) => "twoFactor.error." + (known.includes(code) ? code : "unreachable");
