// About Dorack itself: that somebody hears when it stops, and that there is a
// newer version.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { GuideLink } from "@/components/GuideLink";
import { connectPulse, disconnectPulse, lookForVersion, notificationsKey, saveVersionCheck, type Notifications } from "@/lib/data-source/api";
import { channelError } from "@/lib/channel-error";
import { OverlayName, OverlaySetup } from "@/features/alerts/ClusterUpdate";
import { NewVersion as NewVersionDialog } from "@/features/alerts/NewVersion";
import { codeOf } from "./ConnectParts";

const own = ["absent", "timeout", "server", "unreachable", "rejected", "stuck", "unreadable"];
/** The words for what went wrong on the way to the service outside. */
const pulseError = (code?: string | null) => code && own.includes(code) ? "notify.pulse.error." + code : channelError(code);

export function Pulse({ saved, available, when }: { saved: Notifications["pulse"]; available: boolean; when: (at: string) => string }) {
  const { t } = useTranslation(), qc = useQueryClient();
  const [draft, setDraft] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const root = useRef<HTMLFormElement>(null), acted = useRef(false);
  // The button that was pressed is gone, so the keyboard goes on at what took its place.
  useEffect(() => {
    if (acted.current) root.current?.querySelector<HTMLElement>("input, button")?.focus();
    acted.current = false;
  }, [!!saved]);
  async function run(task: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      await task();
      acted.current = true;
      setDraft("");
      await qc.invalidateQueries({ queryKey: notificationsKey });
    } catch (e) { setError(pulseError(codeOf(e))); }
    setBusy(false);
  }
  const address = draft.trim(), submit = (e: FormEvent) => { e.preventDefault(); if (!saved && address) void run(() => connectPulse(address)); };
  return <form ref={root} className="nc-address" data-testid="pulse" onSubmit={submit} data-leave={busy ? "busy" : draft ? "draft" : undefined}>
    <div className="settings-input-row">
      <span className="settings-field-label" id="pulse-title">{t("notify.pulse.title")}</span>
      <span className="settings-field-hint" id="pulse-hint">{t("notify.pulse.hint")} <GuideLink page={{ en: "notifications/#when-dorack-itself-stops", ko: "notifications/#도락이-멈췄을-때" }} text={t("notify.pulse.howTo")} /></span>
      {saved ? <div className="nc-chat nc-chat--row">
        <div><b>{saved.host ?? t("notify.pulse.unknown")}</b>
          {saved.failing ? <small className="nc-bad" role="alert">{t("notify.pulse.notSent", { time: when(saved.failing.since) })} · {t(pulseError(saved.failing.error))}</small>
            : <small>{t("notify.pulse.sending")}{saved.sentAt && " · " + t("notify.lastSent", { time: when(saved.sentAt) })}</small>}</div>
        <button type="button" className="settings-btn" data-testid="pulse-remove" disabled={busy} onClick={() => void run(disconnectPulse)}>{t("notify.pulse.disconnect")}</button>
      </div> : <span className="nc-line">
        <input className="settings-input" type="password" autoComplete="off" spellCheck={false} value={draft} placeholder="https://hc-ping.com/…" disabled={!available} data-testid="pulse-address"
          aria-labelledby="pulse-title" aria-describedby="pulse-hint" onChange={e => { setError(null); setDraft(e.target.value); }} />
        <button className="settings-btn" data-testid="pulse-connect" disabled={!address || busy}>{t(busy ? "notify.connecting" : "notify.connect")}</button>
      </span>}
    </div>
    {error && <p role="alert" className="settings-err">{t(error, { app: t("notify.pulse.service") })}</p>}
  </form>;
}

export function NewVersion({ version }: { version: Notifications["version"] }) {
  const { t } = useTranslation(), qc = useQueryClient();
  const save = useMutation({ mutationFn: saveVersionCheck, onSettled: () => qc.invalidateQueries({ queryKey: notificationsKey }) });
  const look = useMutation({ mutationFn: lookForVersion, onSuccess: () => qc.invalidateQueries({ queryKey: notificationsKey }) }), [open, setOpen] = useState(false);
  const on = save.isPending ? save.variables : version.on, ask = useRef<HTMLButtonElement>(null);
  return <><div className="settings-field nc-version">
    <div className="settings-field-text">
      <div className="settings-field-label">{t("notify.version.title")}</div>
      <div className="settings-field-hint">{version.own ? t("notify.version.hint", { version: version.own }) : t("notify.version.unknown")}</div>
      {save.isError && <p role="alert" className="settings-err">{t("notify.error.failed")}</p>}
      {look.isError && <p role="alert" className="settings-err">{t("notify.version.failed")}</p>}
      <p role="status" className="settings-field-hint">{look.data && !look.data.newer && t("notify.version.latest")}</p>
    </div>
    {version.own && <button type="button" ref={ask} className="settings-btn" disabled={look.isPending} data-testid="version-look"
      onClick={() => look.mutate(undefined, { onSuccess: found => setOpen(!!found.newer) })}>{t(look.isPending ? "notify.version.looking" : "notify.version.look")}</button>}
    <button type="button" className="sw-switch" role="switch" aria-checked={on && !!version.own} aria-label={t("notify.version.title")} disabled={!version.own || save.isPending} data-testid="version-check"
      onClick={() => save.mutate(!on)}><span /></button>
    {open && look.data?.newer && <NewVersionDialog version={version} newer={look.data.newer} onClose={() => { setOpen(false); ask.current?.focus(); }} />}
  </div>
  {version.own && version.installation === "kubernetes" && <DeployedFrom version={version} />}</>;
}

/** Where a cluster is deployed from, so that updates can be proposed there. */
function DeployedFrom({ version }: { version: Notifications["version"] }) {
  const { t } = useTranslation(), [open, setOpen] = useState(false), change = useRef<HTMLButtonElement>(null);
  return <div className="settings-field nc-overlay" data-testid="overlay">
    <div className="settings-field-text">
      <div className="settings-field-label">{t("newVersion.pull.repo")}</div>
      <div className="settings-field-hint">{version.overlay ? <OverlayName overlay={version.overlay} /> : t("newVersion.pull.hint")}</div>
    </div>
    <button type="button" ref={change} className="settings-btn" onClick={() => setOpen(true)}>{t(version.overlay ? "newVersion.pull.change" : "notify.connect")}</button>
    {open && <OverlaySetup version={version} onClose={() => { setOpen(false); change.current?.focus(); }} />}
  </div>;
}
