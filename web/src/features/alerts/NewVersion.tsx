// The way from the installed version of Dorack to a newer one. It depends on
// how Dorack was installed. The server can only tell that from within, so there
// is a link to the guide for whoever did it another way.
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { GuideLink } from "@/components/GuideLink";
import { fetchTwoFactor } from "@/features/auth/two-factor";
import { CommandText, Dialog, UpdateForm } from "@/features/lab/AgentUpdate";
import { fetchDorackUpdate, updateDorack, type DorackUpdateView, type NewerVersion, type Notifications } from "@/lib/data-source/api";
import { ClusterUpdate } from "./ClusterUpdate";
import { BACKUP, Close, Copy, Head, RELEASES, shut } from "./parts";
import "./NewVersion.css";

const UPDATE = { en: "backup/#update", ko: "backup/#업데이트" } as const,
  ALLOW = { en: "agent/#update-dorack-from-its-page", ko: "agent/#도락-업데이트" } as const;

function Command({ hint, text }: { hint: string; text: string }) {
  const { t } = useTranslation();
  return <section className="agent-command">
    <p>{hint}</p>
    <pre tabIndex={0} aria-label={t("newVersion.command")}><CommandText text={text} /></pre>
    <Copy primary text={text} label={t("newVersion.copyCommand")} />
  </section>;
}

const STEPS = ["get", "back", "start", "works"] as const;
/** Dorack is not there for a part of this. The page keeps asking until the new version answers, or the one from before. */
function Progress({ step, away }: { step: number; away: boolean }) {
  const { t } = useTranslation();
  // It has gone because it is being replaced, whatever was said last. And what it
  // knows after that may be older than what was shown here.
  const said = away ? Math.max(step, 3) : step, [far, setFar] = useState(said), now = Math.max(far, said);
  if (now > far) setFar(now);
  return <div className="nv" data-testid="dorack-updating">
    <ol className="nv-steps" aria-live="polite">{STEPS.map((name, i) => {
      const state = i + 1 < now ? "done" : i + 1 === now ? "now" : "next";
      return <li key={name} data-state={state}>
        <svg viewBox="0 0 20 20" role="img" aria-label={t("newVersion.state." + state)}><circle cx="10" cy="10" r="8" />{state !== "next" && <path d={state === "done" ? "m6.5 10.2 2.4 2.4 4.6-5" : "M10 2a8 8 0 0 1 8 8"} />}</svg>
        <span>{t("newVersion.step." + name)}</span>{away && state === "now" && <em>{t("newVersion.away")}</em>}
      </li>;
    })}</ol>
    <p>{t("newVersion.goesOn")}</p>
    <Close autoFocus />
  </div>;
}

// What the server has written down helps with these, and the guide with those.
const IN_THE_LOG = ["stopped", "lost", "download", "error", "no_answer"], BY_HAND = ["changed", "postgres"];
function Failed({ last, own, children }: { last: NonNullable<DorackUpdateView["last"]>; own: string | null; children: ReactNode }) {
  const { t } = useTranslation(), why = last.reason ?? "error", log = 'sudo journalctl -u "dorack-agent*" -n 50';
  return <div className="nv" data-testid="dorack-update-failed">
    <p>{t("newVersion.reason." + why, { version: last.to, from: last.from, own })}{last.waits && " " + t("newVersion.waits")}{BY_HAND.includes(why) && <> <GuideLink page={UPDATE} text={t("newVersion.guide")} /></>}</p>
    {IN_THE_LOG.includes(why) && <section className="agent-command">
      <p>{t("newVersion.log")}</p>
      <pre tabIndex={0} aria-label={t("newVersion.logCommand")}><CommandText text={log} /></pre>
      <Copy text={log} label={t("newVersion.copyLog")} />
    </section>}
    <Close autoFocus>{children}</Close>
  </div>;
}

export function NewVersion(props: { version: Notifications["version"]; newer: NewerVersion; onClose: () => void }) {
  return props.version.installation === "kubernetes" ? <ClusterUpdate {...props} /> : <HostUpdate {...props} />;
}

function HostUpdate({ version: { own, installation }, newer: { version, signed }, onClose }: Parameters<typeof NewVersion>[0]) {
  const { t } = useTranslation(), files = `${RELEASES}/download/v${version}/`, navigate = useNavigate();
  // Where there is an agent that may do it, that counts more than what this looks like from within.
  const [chosen, choose] = useState<"button" | "command" | null>(null), [began, setBegan] = useState(false);
  const { data, isError, isPending, refetch } = useQuery({ queryKey: ["dorack-update"], queryFn: fetchDorackUpdate, retry: false, staleTime: 0,
    refetchInterval: query => query.state.data?.last?.state === "sent" ? 2000 : false, refetchOnMount: "always" });
  const second = useQuery({ queryKey: ["two-factor"], queryFn: fetchTwoFactor }), last = data?.last;
  const running = last?.state === "sent";
  useEffect(() => { if (running) { setBegan(true); choose(null); } }, [running]);

  if (running) return <Dialog key="running" title={t("newVersion.updating", { version: last.to })} onClose={onClose}><Progress step={last.step ?? 1} away={isError} /></Dialog>;
  // The page is still the one of the version from before.
  if (began && last?.state === "done") return <Dialog key="done" title={t("newVersion.updated", { version: last.to })} onClose={() => location.reload()}>
    <div className="nv" data-testid="dorack-updated"><p>{t("newVersion.kept", { version: last.from })}</p>
      <div className="tf-actions"><button type="button" autoFocus className="settings-btn settings-btn--primary" onClick={shut}>{t("newVersion.reload")}</button></div></div>
  </Dialog>;
  const button = !!data?.ready && !!signed && !last?.waits;
  if (!chosen && last?.state === "failed" && last.to === version) return <Dialog key="failed" title={t("newVersion.failed")} onClose={onClose}><Failed last={last} own={data!.own}>
    {button && second.data?.enabledAt ? <button type="button" className="settings-btn settings-btn--primary" onClick={() => choose("button")}>{t("agent.update.again")}</button>
      : <button type="button" className="settings-btn" onClick={() => choose("command")}>{t("newVersion.byHand")}</button>}
  </Failed></Dialog>;

  const backUp = <p>{t("newVersion.backUp")} <GuideLink page={BACKUP} text={t("newVersion.howToBackUp")} /></p>;
  const head = <Head own={own} version={version} />;
  if (isPending || second.isPending) return <Dialog key="ask" title={t("newVersion.title", { version })} onClose={onClose}><div className="nv">{head}<p role="status">{t("newVersion.checking")}</p><Close /></div></Dialog>;
  if (button && second.data?.enabledAt && chosen !== "command") return <Dialog key="button" title={t("newVersion.title", { version })} onClose={onClose}>
    <div className="nv" data-testid="new-version" data-installation={installation} data-button>
      <UpdateForm send={code => updateDorack(version, code)} onSent={refetch} onRefused={() => void refetch()} onClose={onClose} unavailable="newVersion.unavailable">
        {head}
        <dl className="nv-facts">{(["access", "backup", "return"] as const).map(name => <div key={name}><dt>{t("newVersion.fact." + name)}</dt><dd>{t(`newVersion.fact.${name}Hint`)}</dd></div>)}</dl>
      </UpdateForm>
    </div>
  </Dialog>;
  return <Dialog key="ask" title={t("newVersion.title", { version })} onClose={onClose}>
    <div className="nv" data-testid="new-version" data-installation={installation}>
      {head}
      {installation === "portainer" ? <>
        {backUp}
        <p>{t("newVersion.stack")} <a className="nc-link" href={files + "compose.yaml"} target="_blank" rel="noopener noreferrer">{t("newVersion.getFile")} ↗</a></p>
      </> : installation === "compose" ? <>
        <Command hint={t("newVersion.run")} text={`curl -fsSLO ${files}update.sh\nsh update.sh`} />
        <p>{t("newVersion.promise")}</p>
        {!data?.ready && <p className="nv-allow">{t("newVersion.allow")} <GuideLink page={ALLOW} text={t("newVersion.howToAllow")} /></p>}
      </> : <>
        {backUp}
        <Command hint={t(installation === "windows" ? "newVersion.runWindows" : "newVersion.runMac")}
          text={`${installation === "windows" ? "curl.exe" : "curl"} -fsSLO ${files}compose.yaml\ndocker compose up -d --wait`} />
      </>}
      {button && !second.data?.enabledAt && <p className="nv-allow">{t("agent.update.needSecond")} <button type="button" className="nc-link" onClick={() => { onClose(); navigate("/settings/account"); }}>{t("agent.update.setSecond")}</button></p>}
      <p className="nv-other">{t("newVersion.other")} <GuideLink page={UPDATE} text={t("newVersion.guide")} /></p>
    </div>
    <Close />
  </Dialog>;
}
