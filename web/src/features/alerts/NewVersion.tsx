// The way from the installed version of Dorack to a newer one. It depends on
// how Dorack was installed. The server can only tell that from within, so there
// is a link to the guide for whoever did it another way.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { GuideLink } from "@/components/GuideLink";
import { CommandText, Dialog } from "@/features/lab/AgentUpdate";
import { copyText } from "@/lib/copy-text";
import type { NewerVersion, Notifications } from "@/lib/data-source/api";
import "./NewVersion.css";

const REPO = "https://github.com/sdin99/dorack/releases", BACKUP = { en: "backup/#back-up", ko: "backup/#백업" } as const, UPDATE = { en: "backup/#update", ko: "backup/#업데이트" } as const;

function Copy({ text, label, primary }: { text: string; label: string; primary?: boolean }) {
  const { t } = useTranslation(), [said, setSaid] = useState("");
  return <span className="nv-copy">
    <button type="button" className={"settings-btn" + (primary ? " settings-btn--primary" : "")} aria-label={label} onClick={async event => {
      try { await copyText(text, event.currentTarget); setSaid("agent.copied"); } catch { setSaid("agent.copyFailed"); }
    }}>{t("newVersion.copy")}</button>
    <span role="status">{said && t(said)}</span>
  </span>;
}

function Command({ hint, text }: { hint: string; text: string }) {
  const { t } = useTranslation();
  return <section className="agent-command">
    <p>{hint}</p>
    <pre tabIndex={0} aria-label={t("newVersion.command")}><CommandText text={text} /></pre>
    <Copy primary text={text} label={t("newVersion.copyCommand")} />
  </section>;
}

export function NewVersion({ version: { own, installation }, newer: { version, digest }, onClose }: { version: Notifications["version"]; newer: NewerVersion; onClose: () => void }) {
  const { t } = useTranslation(), files = `${REPO}/download/v${version}/`;
  const backUp = <p>{t("newVersion.backUp")} <GuideLink page={BACKUP} text={t("newVersion.howToBackUp")} /></p>;
  return <Dialog title={t("newVersion.title", { version })} onClose={onClose}>
    <div className="nv" data-testid="new-version" data-installation={installation}>
      <p>{t("newVersion.own", { version: own })} <a className="nc-link" href={`${REPO}/tag/v${version}`} target="_blank" rel="noopener noreferrer">{t("newVersion.changes")} ↗</a></p>
      {installation === "kubernetes" ? <>
        {backUp}
        <p>{t("newVersion.overlay")}</p>
        <dl>
          <div><dt>ref</dt><dd>v{version}</dd><Copy text={"v" + version} label={t("newVersion.copyValue", { name: "ref" })} /></div>
          {digest ? <div><dt>digest</dt><dd>{digest}</dd><Copy text={digest} label={t("newVersion.copyValue", { name: "digest" })} /></div>
            : <div><dt>digest</dt><dd className="nv-missing">{t("newVersion.noDigest")} <a className="nc-link" href={files + "compose.yaml"} target="_blank" rel="noopener noreferrer">compose.yaml ↗</a></dd></div>}
        </dl>
      </> : installation === "portainer" ? <>
        {backUp}
        <p>{t("newVersion.stack")} <a className="nc-link" href={files + "compose.yaml"} target="_blank" rel="noopener noreferrer">{t("newVersion.getFile")} ↗</a></p>
      </> : installation === "compose" ? <>
        <Command hint={t("newVersion.run")} text={`curl -fsSLO ${files}update.sh\nsh update.sh`} />
        <p>{t("newVersion.promise")}</p>
      </> : <>
        {backUp}
        <Command hint={t(installation === "windows" ? "newVersion.runWindows" : "newVersion.runMac")}
          text={`${installation === "windows" ? "curl.exe" : "curl"} -fsSLO ${files}compose.yaml\ndocker compose up -d --wait`} />
      </>}
      {installation !== "kubernetes" && <p className="nv-other">{t("newVersion.other")} <GuideLink page={UPDATE} text={t("newVersion.guide")} /></p>}
    </div>
    {/* Closed like with Escape, so that the focus can go back to what is behind it. */}
    <div className="tf-actions"><button type="button" className="settings-btn" onClick={event => event.currentTarget.closest("dialog")!.close()}>{t("action.close")}</button></div>
  </Dialog>;
}
