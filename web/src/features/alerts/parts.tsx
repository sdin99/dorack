// What the windows about a new version have in common.
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { copyText } from "@/lib/copy-text";

export const RELEASES = "https://github.com/sdin99/dorack/releases", BACKUP = { en: "backup/#back-up", ko: "backup/#백업" } as const;

export function Copy({ text, label, primary }: { text: string; label: string; primary?: boolean }) {
  const { t } = useTranslation(), [said, setSaid] = useState("");
  return <span className="nv-copy">
    <button type="button" className={"settings-btn" + (primary ? " settings-btn--primary" : "")} aria-label={label} onClick={async event => {
      try { await copyText(text, event.currentTarget); setSaid("agent.copied"); } catch { setSaid("agent.copyFailed"); }
    }}>{t("newVersion.copy")}</button>
    <span role="status">{said && t(said)}</span>
  </span>;
}

// Closed like with Escape, so that the focus can go back to what is behind it.
export const shut = (event: { currentTarget: HTMLElement }) => event.currentTarget.closest("dialog")!.close();
export function Close({ children, ...rest }: { children?: ReactNode; autoFocus?: boolean }) {
  const { t } = useTranslation();
  return <div className="tf-actions"><button type="button" className="settings-btn" onClick={shut} {...rest}>{t("action.close")}</button>{children}</div>;
}

export function Head({ own, version }: { own: string | null; version: string }) {
  const { t } = useTranslation();
  return <p>{t("newVersion.own", { version: own })} <a className="nc-link" href={`${RELEASES}/tag/v${version}`} target="_blank" rel="noopener noreferrer">{t("newVersion.changes")} ↗</a></p>;
}
