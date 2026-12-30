import { useState } from "react";
import { useTranslation } from "react-i18next";
import { agentAddress, isWindows } from "@/features/lab/agent";
import { copyText } from "@/lib/copy-text";
import type { Job } from "@/lib/data-source/api";
import { signalAddress, signalCommand } from "../../../../api/src/jobs/command";
import { toneOf, useJobText } from "./text";

const KINDS = ["linux", "windows", "url"] as const;

/** The only time the address of a job is shown. */
export function JobSignal({ job, secret, heard, os }: { job: Job; secret: string; heard: boolean; os: unknown }) {
  const { t } = useTranslation(), text = useJobText(), [kind, setKind] = useState<typeof KINDS[number]>(isWindows(os) ? "windows" : "linux"), [start, setStart] = useState(false);
  const [origin, setOrigin] = useState(location.origin), [copied, setCopied] = useState(""), [opened] = useState(() => agentAddress(location.origin)?.local);
  const target = agentAddress(origin), address = signalAddress(target?.url ?? location.origin, secret), own = t("jobs.signal." + (kind === "windows" ? "ownScript" : "own"));
  const command = kind === "url" ? address : signalCommand(kind, address, start ? own : undefined), [before, after] = start && kind !== "url" ? command.split(own) : [command];
  const state = text.brief(job);
  return <div className="job-signal">
    <div className="settings-seg" role="group" aria-label={t("jobs.signal.kind")}>{KINDS.map(one => <button key={one} type="button" aria-pressed={kind === one} className={"settings-seg-btn" + (kind === one ? " settings-seg-btn--on" : "")}
      onClick={() => { setKind(one); setCopied(""); }}>{one === "url" ? t("jobs.signal.url") : one === "linux" ? "Linux" : "Windows"}</button>)}</div>
    {opened && <label>{t("agent.address")}<input className="nf-input" type="url" autoComplete="off" spellCheck={false} value={origin} aria-invalid={!target} onChange={e => { setOrigin(e.target.value); setCopied(""); }} /></label>}
    {!target ? <p role="alert" className="node-monitor-error">{t("agent.addressInvalid")}</p> : (target.local || target.plain) && <p className="agent-warning">{t(target.local ? "agent.addressLocal" : "jobs.signal.plain")}</p>}
    <p>{kind === "url" ? t("jobs.signal.urlText") : t(`jobs.signal.${kind}${start ? "Start" : ""}`, { own })}</p>
    <pre tabIndex={0} aria-label={t(kind === "url" ? "jobs.signal.address" : "jobs.signal.command")}><code>{before}{after !== undefined && <><i>{own}</i>{after}</>}</code></pre>
    {kind !== "url" && <label className="agent-docker"><input type="checkbox" data-testid="job-start" checked={start} onChange={e => { setStart(e.target.checked); setCopied(""); }} />
      <span>{t("jobs.signal.start")}<small>{t("jobs.signal.startHint")}</small></span></label>}
    <div className="agent-actions"><button type="button" className="nf-btn nf-btn--primary" disabled={!target} onClick={async event => {
      try { await copyText(command, event.currentTarget); setCopied("agent.copied"); } catch { setCopied("agent.copyFailed"); }
    }}>{t(kind === "url" ? "jobs.signal.copyAddress" : "agent.copy")}</button><span role="status">{copied && t(copied)}</span></div>
    <p>{t("jobs.signal.once")}</p>
    <div className="job-wait" role="status" data-testid="job-heard" data-state={heard ? toneOf(job.state) : "waiting"}><i className="job-dot" aria-hidden="true" />
      <span>{t(heard ? "jobs.signal.heard" : "jobs.signal.waiting")}<small>{heard ? [text.state(job.state), state].filter(Boolean).join(" · ") : t("jobs.signal.try")}</small></span></div>
  </div>;
}
