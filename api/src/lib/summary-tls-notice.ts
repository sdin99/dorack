// Per listener, never shared via the node incident table or the public API.
const day = 86_400_000;
export type Chain = { from: number; until: number; digest: string };
export type TlsFailure = "files" | "certificate" | "bind" | "early" | "expired";
type Kind = "expiring" | "replacement" | "blocked" | "expired" | "early" | "recovered";
export type TlsNotice = { kind: Kind; at: number; remaining: number | null };
export type TlsDetails = {
  host: string;
  checkedAt: number;
  expiresAt: number | null;
  lastExpiredAt: number | null;
  reason: TlsFailure | null;
  notice: TlsNotice | null;
};

export function warningDays(chain: Chain, now: number) {
  const left = chain.until - now;
  return [1, 7, 30].find(d => left > 0 && left <= d * day && chain.until - chain.from > d * day);
}

// Keep one incident, not one per check, threshold, tab or administrator.
export class TlsHistory {
  private incident = "";
  private changedAt = 0;
  private checkedAt = 0;
  private lastExpiry: number | null = null;
  private recovered = false;

  update(chain: Chain | undefined, failure: TlsFailure | undefined, now: number, checked = false): TlsNotice | null {
    if (checked) this.checkedAt = now;
    if (chain) this.lastExpiry = chain.until;
    const expired = chain && now >= chain.until;
    const early = chain && now < chain.from;
    const usable = chain && !expired && !early;
    const threshold = usable ? warningDays(chain, now) : undefined;
    const kind = !usable
      ? expired || failure === "expired" ? "expired" : early || failure === "early" ? "early" : "blocked"
      : failure ? "replacement" : threshold ? "expiring" : undefined;
    const id = kind ? [kind, failure, threshold, chain?.digest].join("/") : "";
    if (this.incident !== id) {
      this.incident = id;
      this.changedAt = now;
      this.recovered = !kind;
    }
    if (!kind && (!this.recovered || now - this.changedAt >= day)) return null;
    return { kind: kind ?? "recovered", at: this.changedAt, remaining: usable && kind ? chain.until - now : null };
  }

  details(host: string, chain: Chain | undefined, failure: TlsFailure | undefined, now: number): TlsDetails {
    const notice = this.update(chain, failure, now);
    const usable = chain && now >= chain.from && now < chain.until;
    return {
      host, checkedAt: this.checkedAt, reason: failure ?? null, notice,
      expiresAt: usable ? chain.until : null,
      lastExpiredAt: !usable && this.lastExpiry !== null && this.lastExpiry <= now ? this.lastExpiry : null,
    };
  }
}
