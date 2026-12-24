import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TlsDetails } from "@/lib/data-source/summary-keys";
import { timeLeft } from "@/lib/tls-time";

export function CertificateStatus({ details, paused, configured, control, retry, check }: {
  details: TlsDetails; paused: boolean; configured: boolean; control: ReactNode; retry: ReactNode; check: string;
}) {
  const { t, i18n } = useTranslation();
  const { notice, reason, checkedAt, host, expiresAt, lastExpiredAt } = details;
  const kind = notice?.kind;
  const warning = kind === "replacement" || kind === "expiring";
  const expiry = expiresAt ?? lastExpiredAt;
  const date = (at: number) => <time dateTime={new Date(at).toISOString()}>{new Date(at).toLocaleString(
    i18n.language, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit",
      minute: "2-digit", hourCycle: "h23", timeZoneName: "short" })}</time>;
  const status = !configured ? t("tls." + (kind === "early" || kind === "expired" ? kind : "blocked"))
    : warning && notice?.remaining ? timeLeft(notice.remaining, t) : t("tls.healthy");
  const hint = paused ? t("tls.pauseHint") : !configured ? t("restricted.recoveryStop")
    : kind === "expiring" ? t("tls.renew") : t("tls.scope");
  return <>
    <div className="cert-line cert-head">
      <strong data-testid="summary-control-state">{t("tls.external")}
        {paused && <span className="cert-warn">{t("tls.paused")}</span>}
      </strong>
      {control}
    </div>
    <div className="cert-line">
      <div className="cert-state">{t("tls.server")} <strong className={!configured ? "cert-error" : warning ? "cert-warn" : "cert-ok"}
        data-testid="summary-tls-state">{status}</strong></div>
      <small>{t("tls.checked")} {date(checkedAt)}</small>
    </div>
    <div className="cert-line">
      <bdi>{host}</bdi>
      {expiry !== null && <small>{t(expiresAt ? "tls.expires" : "tls.previous")} {date(expiry)}</small>}
    </div>
    <div className="cert-line cert-foot">
      <div>
        {kind === "replacement" && <strong className="cert-warn" data-testid="summary-tls-warning">
          {t("tls.fallback")}</strong>}
        {reason && <p data-testid="summary-transport-error">{t("restricted.transport_" + reason)}</p>}
        {kind === "recovered" && notice && <strong className="cert-ok">{t("tls.recovered")} · {date(notice.at)}</strong>}
        {(paused || !configured || !reason) && <p>{hint}</p>}
        <div role="status">{check && <p className={check === "tlsCheckFailed" ? "settings-err" : ""}>
          {t("restricted." + check)}</p>}</div>
      </div>
      {retry}
    </div>
  </>;
}
