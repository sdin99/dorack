// A newer version where Dorack runs on Kubernetes. The version is a line in the
// repository that the cluster is deployed from, so it is changed there. A workflow
// in that repository can propose it, and Dorack links to what it proposed.
import { useId, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { GuideLink } from "@/components/GuideLink";
import { Dialog } from "@/features/lab/AgentUpdate";
import { connectOverlay, disconnectOverlay, notificationsKey, type NewerVersion, type Notifications } from "@/lib/data-source/api";
import { overlayLinks, overlayOf, workflowFor, WORKFLOW, type Overlay } from "../../../../api/src/notify/overlay";
import { Close, Copy, Head, RELEASES, shut } from "./parts";
import "./NewVersion.css";

type Version = Notifications["version"];
const PULLS = { en: "kubernetes/#update-pull-requests", ko: "kubernetes/#업데이트-pr" } as const, BACKUP = { en: "backup/#back-up-before-each-update", ko: "backup/#업데이트-직전-백업" } as const;

export function OverlayName({ overlay: { repo, path } }: { overlay: Overlay }) {
  const { t } = useTranslation();
  return <>{path ? t("newVersion.pull.in", { repo: "github.com/" + repo, path }) : "github.com/" + repo}</>;
}

/** Which repository, and the file that goes there. */
export function OverlaySetup({ version, onClose }: { version: Version; onClose: () => void }) {
  const { t } = useTranslation(), qc = useQueryClient(), id = useId();
  const [repo, setRepo] = useState(version.overlay ? "https://github.com/" + version.overlay.repo : ""), [path, setPath] = useState(version.overlay?.path ?? "");
  const [busy, setBusy] = useState(false), [error, setError] = useState<"repo" | "path" | "failed" | null>(null);
  const typed = overlayOf(repo, path), good = typeof typed === "object" ? typed : null, folder = overlayOf("example/cluster", path);
  const file = workflowFor(good ?? (typeof folder === "object" ? folder : { repo: "", path: "" }), version.own!, version.commit);
  async function run(task: () => Promise<unknown>, close: () => void) {
    setBusy(true); setError(null);
    try {
      await task();
      await qc.invalidateQueries({ queryKey: notificationsKey });
      close();
    } catch { setError("failed"); setBusy(false); }
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const box = e.currentTarget.closest("dialog")!;
    if (busy) return;
    if (good) return void run(() => connectOverlay(good), () => box.close());
    setError(typed as "repo" | "path");
    e.currentTarget.querySelector<HTMLElement>(`[name=${typed as string}]`)?.focus();
  }
  const field = (name: "repo" | "path", value: string, set: (value: string) => void, placeholder: string) => <div className="tf-field">
    <label htmlFor={id + name}>{t("newVersion.setup." + name)}</label>
    <input id={id + name} name={name} className="settings-input" value={value} placeholder={placeholder} autoComplete="off" spellCheck={false} autoCapitalize="off" aria-invalid={error === name} aria-describedby={`${id}${name}-hint`}
      onChange={e => { set(e.target.value); setError(null); }} />
    <small id={`${id}${name}-hint`} className={error === name ? "settings-err" : undefined} role={error === name ? "alert" : undefined}>{t(`newVersion.setup.${name}${error === name ? "Wrong" : "Hint"}`)}</small>
  </div>;
  return <Dialog title={t("newVersion.setup.title")} onClose={onClose}>
    <form className="nv nv-setup" onSubmit={submit} noValidate data-testid="overlay-setup">
      {field("repo", repo, setRepo, "https://github.com/example/cluster")}
      {field("path", path, setPath, "apps/dorack")}
      <section className="agent-command">
        <p>{t("newVersion.setup.file")}<code>{WORKFLOW}</code></p>
        <pre tabIndex={0} aria-label={WORKFLOW}><code>{file}</code></pre>
        <Copy text={file} label={t("newVersion.setup.copy")} />
      </section>
      <p>{t("newVersion.setup.allow")} {good && <a className="nc-link" href={overlayLinks(good, "").settings} target="_blank" rel="noopener noreferrer">{t("newVersion.setup.settings")} ↗</a>}</p>
      <p className="nv-other">{t("newVersion.setup.noToken")} <GuideLink page={PULLS} text={t("newVersion.setup.guide")} /></p>
      {error === "failed" && <p role="alert" className="settings-err">{t("notify.error.failed")}</p>}
      <div className="tf-actions">
        {version.overlay && <button type="button" className="settings-btn nv-off" disabled={busy} onClick={e => { const box = e.currentTarget.closest("dialog")!; void run(disconnectOverlay, () => box.close()); }}>{t("newVersion.setup.disconnect")}</button>}
        <button type="button" className="settings-btn" onClick={shut}>{t("action.cancel")}</button>
        <button className="settings-btn settings-btn--primary" disabled={busy}>{t("action.save")}</button>
      </div>
    </form>
  </Dialog>;
}

export function ClusterUpdate({ version, newer: { version: next, digest, signed }, onClose }: { version: Version; newer: NewerVersion; onClose: () => void }) {
  const { t } = useTranslation(), [setting, setSetting] = useState(false), { own, overlay, backup } = version;
  if (setting) return <OverlaySetup key="setup" version={version} onClose={() => setSetting(false)} />;

  const saved = backup === "on" ? t("newVersion.pull.backup.on") : <>{t("newVersion.pull.backup." + backup)} <GuideLink page={BACKUP} text={t(backup === "off" ? "newVersion.howToBackUp" : "newVersion.pull.backup.check")} /></>;
  if (overlay && signed) {
    const links = overlayLinks(overlay, next), fact = (name: string, text: React.ReactNode) => <div><dt>{name}</dt><dd>{text}</dd></div>;
    return <Dialog key="pull" title={t("newVersion.title", { version: next })} onClose={onClose}>
      <div className="nv" data-testid="new-version" data-installation="kubernetes" data-pull>
        <Head own={own} version={next} />
        <p>{t("newVersion.pull.merge")}</p>
        <dl className="nv-facts">
          {fact(t("newVersion.pull.repo"), <OverlayName overlay={overlay} />)}
          {fact(t("newVersion.fact.access"), t("newVersion.pull.access"))}
          {fact(t("newVersion.fact.backup"), saved)}
          {fact(t("newVersion.fact.return"), t("newVersion.pull.return", { version: own }))}
        </dl>
        <p className="nv-other">{t("newVersion.pull.daily")} <a className="nc-link" href={links.runs} target="_blank" rel="noopener noreferrer">{t("newVersion.pull.now")} ↗</a></p>
        <Close><a className="settings-btn settings-btn--primary" href={links.pulls} target="_blank" rel="noopener noreferrer">{t("newVersion.pull.open")} ↗</a></Close>
      </div>
    </Dialog>;
  }
  return <Dialog key="values" title={t("newVersion.title", { version: next })} onClose={onClose}>
    <div className="nv" data-testid="new-version" data-installation="kubernetes">
      <Head own={own} version={next} />
      {overlay && <p>{t("newVersion.pull.unsigned")}</p>}
      <p>{saved}</p>
      <p>{t("newVersion.overlay")}</p>
      <dl>
        <div><dt>ref</dt><dd>v{next}</dd><Copy text={"v" + next} label={t("newVersion.copyValue", { name: "ref" })} /></div>
        {digest ? <div><dt>digest</dt><dd>{digest}</dd><Copy text={digest} label={t("newVersion.copyValue", { name: "digest" })} /></div>
          : <div><dt>digest</dt><dd className="nv-missing">{t("newVersion.noDigest")} <a className="nc-link" href={`${RELEASES}/download/v${next}/compose.yaml`} target="_blank" rel="noopener noreferrer">compose.yaml ↗</a></dd></div>}
      </dl>
      {!overlay && <p className="nv-allow">{t("newVersion.pull.hint")} <button type="button" className="nc-link" onClick={() => setSetting(true)}>{t("newVersion.setup.title")}</button></p>}
      <Close />
    </div>
  </Dialog>;
}
