import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/lib/auth/AuthProvider";
import { twoFactor } from "./two-factor";
import "./two-factor.css";

/** Someone had the password but not the second step. Shown once, after signing in. */
export function FailedSignIns({ onChangePassword }: { onChangePassword: () => void }) {
  const { t, i18n } = useTranslation();
  const [failed] = useState(useAuth().failed);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (failed) dialog.current?.showModal(); }, [failed]);
  if (!failed) return null;
  const time = new Date(failed.at).toLocaleString(i18n.language, { dateStyle: "medium", timeStyle: "short" });
  return <dialog ref={dialog} className="tf-dialog" aria-labelledby="tf-failed" data-testid="failed-sign-ins"
    onKeyDown={e => e.stopPropagation()}
    onClose={() => void twoFactor("seen", { count: failed.count }).catch(() => {})}>
    <h2 id="tf-failed" className="tf-warn">{t("twoFactor.failed.title", { count: failed.count })}</h2>
    <p>{t("twoFactor.failed.text", { time })}</p>
    <div className="tf-actions">
      <button className="settings-btn" onClick={() => dialog.current?.close()}>{t("twoFactor.failed.seen")}</button>
      <button className="settings-btn settings-btn--primary"
        onClick={() => { dialog.current?.close(); onChangePassword(); }}>{t("settings.changePassword")}</button>
    </div>
  </dialog>;
}
