import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { pauseSummary, resumeSummary, reviewResume, type ResumeReview, type TransportError } from "@/lib/data-source/summary-keys";

export function SummaryControl({ paused, configured, transportError, refresh }: {
  paused: boolean; configured: boolean; transportError?: TransportError; refresh: () => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const label = (key: string, count?: number) => t("restricted." + key, { count });
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [plan, setPlan] = useState<ResumeReview>();
  const [checked, setChecked] = useState(false);
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    if (!plan) return;
    const timer = window.setTimeout(() => setExpired(true), Math.max(0, plan.until - Date.now()));
    return () => window.clearTimeout(timer);
  }, [plan]);

  async function act(confirm: boolean) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      if (!confirm) {
        setChecked(false);
        setExpired(false);
        const review = paused ? await reviewResume() : undefined;
        setPlan(review);
        dialog.current?.showModal();
        return;
      }
      if (plan) {
        if (!checked || expired || !paused) return;
        await resumeSummary(plan);
      } else {
        if (paused) return;
        await pauseSummary();
      }
      dialog.current?.close();
      await refresh();
    } catch (e) {
      dialog.current?.close();
      setError(e instanceof Error && e.message === "changed" ? "changed" : "controlError");
      await refresh();
    } finally { setBusy(false); }
  }

  const stale = expired || paused !== !!plan || (!!plan && !configured);
  return <div className={"sk-info sk-control" + (paused || transportError ? " sk-stopped" : "")}>
    <div role="status">
      <strong data-testid="summary-control-state">{label(paused ? "pauseTitle" : transportError ? "unavailableTitle" : "intro")}</strong>
      {transportError && <p data-testid="summary-transport-error">{label("transport_" + transportError)}</p>}
      {paused || configured ? <p>{label(paused ? "pauseHint" : "optIn")}</p> : <p>{label("recoveryStop")}</p>}
      {!configured && !transportError && <p>{label("offTitle")}</p>}
    </div>
    {(configured || !paused) && <button className={"settings-btn" + (paused ? "" : " sk-danger")}
      data-testid={paused ? "summary-resume" : "summary-pause"} disabled={busy}
      onClick={() => void act(false)}>{label(paused ? "resumeReview" : "pauseAll")}</button>}
    {error && <p className="settings-err" role="alert">{label(error)}</p>}
    <dialog ref={dialog} className="sk-dialog sk-control-dialog" aria-labelledby="summary-control-title"
      onKeyDown={e => e.stopPropagation()} onCancel={e => { if (busy) e.preventDefault(); }}
      onClose={() => setPlan(undefined)}>
      <h2 id="summary-control-title">{label(plan ? "resumeTitle" : "pauseConfirm")}</h2>
      {plan ? <>
        <p>{label("resumeCount", plan.rows.length)}</p>
        {plan.rows.length > 0 && <ul className="sk-recovery" data-testid="summary-resume-list">
          {plan.rows.map(row => <li key={row.id}>
            <strong>{row.name}</strong>
            <small>{label("targets")} {label("count", row.count)} · {label("expires")} {new Date(row.expiresAt).toLocaleString(
              i18n.language, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit",
                minute: "2-digit", hourCycle: "h23", timeZoneName: "short" })}</small>
          </li>)}
        </ul>}
        <p>{label("recoveryHint")}</p>
      </> : <p>{label("pauseImpact")}</p>}
      {stale ? <p role="alert" className="settings-err">{label("changed")}</p> :
        plan && <label className="sk-consent"><input type="checkbox" checked={checked}
          data-testid="summary-resume-consent" disabled={busy} onChange={e => setChecked(e.target.checked)} />
          {label("resumeConsent")}</label>}
      <div className="sk-actions">
        <button className="settings-btn" disabled={busy} onClick={() => dialog.current?.close()}>{label("cancel")}</button>
        <button className={"settings-btn " + (plan ? "settings-btn--primary" : "sk-red")}
          data-testid="summary-control-confirm" disabled={busy || stale || (!!plan && !checked)}
          onClick={() => void act(true)}>{label(plan ? "resumeNow" : "pauseNow")}</button>
      </div>
    </dialog>
  </div>;
}
