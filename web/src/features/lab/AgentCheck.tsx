import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Gap } from "@/components/Gap";
import { useAuth } from "@/lib/auth/AuthProvider";
import { useNow } from "@/lib/use-now";
import { copyText } from "@/lib/copy-text";
import type { AgentView } from "@/lib/data-source/api";
import { isSilent } from "../../../../api/src/agents/policy";
import { AGENT_VERSION, wayToUpdate } from "../../../../api/src/agents/release";
import { agentAddress, agentCommand, CODE_LASTS_MS, installCommand, isWindows, type AgentSetup } from "./agent";
import { AllowedOption, CommandText, failureOf, UpdateAction, useUpdates } from "./AgentUpdate";
import { HealthAge } from "./HealthAge";

export function TimeLeft({ until }: { until: number }) {
  const { t } = useTranslation();
  const seconds = Math.max(0, Math.ceil((until - useNow()) / 1000));
  return <>{t("agent.left", { minutes: Math.floor(seconds / 60), seconds: String(seconds % 60).padStart(2, "0") })}</>;
}

/** The command with the code that is out, and what somebody chose for it. */
export function useInstallCommand(setup: AgentSetup, os: unknown) {
  const [address, setAddress] = useState(location.origin);
  const [windows, setWindows] = useState(isWindows(setup.agent?.host?.os ?? os));
  const [docker, setDocker] = useState(setup.agent?.docker?.state === "on");
  // A Windows computer is often somebody's own, so there it has to be chosen.
  const [processes, setProcesses] = useState<boolean | null>(setup.agent?.processes ? setup.agent.processes !== "off" : null);
  const [updates, setUpdates] = useState(setup.agent?.update?.state !== "off");
  const target = agentAddress(address);
  const allowed = { docker, processes: processes ?? !windows, updates: updates && !(target?.plain && !target.local) };
  const text = target && setup.code && installCommand(windows, target.url, setup.code.code, allowed);
  return { address, setAddress, windows, setWindows, target, allowed, text, choose: { docker: setDocker, processes: setProcesses, updates: setUpdates } };
}

/** The address of Dorack, and what the agent may collect and do. */
export function InstallChoices({ command, changed }: { command: ReturnType<typeof useInstallCommand>; changed: () => void }) {
  const { t } = useTranslation();
  const { target, windows, allowed } = command, open = !!target?.plain && !target.local;
  const choose = (name: keyof typeof command.choose) => (on: boolean) => { command.choose[name](on); changed(); };
  return <>
    <label>{t("agent.address")}<input className="nf-input" type="url" autoComplete="off" spellCheck={false}
      value={command.address} aria-invalid={!target} onChange={e => { command.setAddress(e.target.value); changed(); }} /></label>
    {!target ? <p role="alert" className="node-monitor-error">{t("agent.addressInvalid")}</p>
      : (target.local || target.plain) && <p className="agent-warning">{t(target.local ? "agent.addressLocal" : "agent.addressPlain")}</p>}
    {!windows && <AllowedOption name="docker" checked={allowed.docker} onChange={choose("docker")} />}
    <AllowedOption name="processes" checked={allowed.processes} onChange={choose("processes")} />
    <AllowedOption name="updates" checked={allowed.updates} disabled={open} onChange={choose("updates")}
      why={open ? t("agent.updates.http") : windows ? t("agent.updates.whyWindows") : undefined} />
  </>;
}

function Command({ setup, name, os }: { setup: AgentSetup; name: string; os: unknown }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState("");
  const { code, state, busy } = setup, command = useInstallCommand(setup, os), { windows, text } = command;
  const renew = <button type="button" className="nf-btn" disabled={busy} onClick={() => { setCopied(""); void setup.renew(); }}>
    {t(busy ? "agent.creating" : state === "none" ? "agent.create" : "agent.renew")}
  </button>;
  const about = !setup.agent && <p>{t("agent.start")}<Gap />{t("agent.other")}</p>;
  if (!code || state !== "waiting") return <section className="agent-command" data-code={state}>
    {about}{state !== "none" && <p>{t("agent." + state)}</p>}
    <div className="agent-actions">{renew}</div>
  </section>;
  return <section className="agent-command" data-code={state}>
    {about}
    <div className="agent-os">{t("agent.os")}
      <div className="settings-seg" role="group" aria-label={t("agent.os")}>
        {[false, true].map(value => <button key={String(value)} type="button" aria-pressed={windows === value}
          className={"settings-seg-btn" + (windows === value ? " settings-seg-btn--on" : "")}
          onClick={() => { command.setWindows(value); setCopied(""); }}>{value ? "Windows" : "Linux"}</button>)}
      </div>
      {windows && <p>{t("agent.windows")}</p>}
    </div>
    <InstallChoices command={command} changed={() => setCopied("")} />
    {text && <>
      <p>{t(windows ? "agent.runWindows" : "agent.run", { name })}</p>
      <pre tabIndex={0} aria-label={t("agent.command")}><CommandText text={text} /></pre>
      <div className="agent-actions">
        <button type="button" className="nf-btn nf-btn--primary" onClick={async event => {
          try { await copyText(text, event.currentTarget); setCopied("agent.copied"); }
          catch { setCopied("agent.copyFailed"); }
        }}>{t("agent.copy")}</button>
        {renew}
      </div>
      <p role="status">{copied && t(copied)}</p>
    </>}
    <p className="agent-wait">{t("agent.wait")} · <TimeLeft until={code.at + CODE_LASTS_MS} /><br />{t("agent.closable")}</p>
  </section>;
}

function Agent({ agent, name, checkPort }: { agent: AgentView; name: string; checkPort: boolean }) {
  const { t, i18n } = useTranslation();
  const { state, host, lastSeenAt } = agent;
  const quiet = isSilent(state), windows = isWindows(host?.os);
  const docker = agent.docker?.state, last = agent.lastUpdate, failure = failureOf(agent);
  const updates = useUpdates();
  const under = updates.batch?.running && updates.batch.hosts.some(host => host.agentId === agent.id && ["queued", "sent"].includes(host.state));
  const facts = [["agent.host", host?.name], ["agent.os", host?.os],
    ["agent.version", under ? t("agent.update.now", { version: AGENT_VERSION }) : <>{agent.version}{wayToUpdate(agent) && <>
      {" · "}<b className="agent-new">{t("agent.update.short", { version: AGENT_VERSION })}</b></>}</>],
    ["agent.docker.title", docker && docker !== "none" && t("agent.docker." + docker, { count: agent.docker?.total ?? 0 })],
    ["agent.processes.title", agent.processes && t("agent.processes." + agent.processes)],
    ["agent.updates.title", agent.update && t("agent.updates." + agent.update.state)],
    ["agent.updates.last", last?.state === "done" && `${last.fromVersion} → ${last.version} · ${new Date(last.at).toLocaleString(i18n.language, { dateStyle: "medium", timeStyle: "short" })} · ${last.askedBy}`]] as const;
  // Only somebody on that host can turn these on.
  const off = quiet ? [] : [docker === "off" && "docker on", agent.processes === "off" && "processes on", agent.update?.state === "off" && "updates on"].filter(word => typeof word === "string");
  return <section className="agent-card" data-state={agent.status}>
    <strong role="status">{t("agent.state." + state)}</strong>
    {lastSeenAt && <p>{t("agent.lastSignal")} {quiet
      ? <time dateTime={lastSeenAt}>{new Date(lastSeenAt).toLocaleString(i18n.language)}</time>
      : <HealthAge iso={lastSeenAt} />}
      {quiet && checkPort && " · " + t(state === "stopped" ? "agent.portAnswers" : "agent.portSilent")}</p>}
    {(quiet || ["late", "duplicate"].includes(state)) && <p>
      {t(state === "stopped" && windows ? "agent.hint.stoppedWindows" : "agent.hint." + state)}</p>}
    <dl>{facts.map(([label, value]) => value && <div key={label}><dt>{t(label)}</dt><dd>{value}</dd></div>)}</dl>
    {failure && !under && <p className="agent-warning">{t("agent.update.reason." + failure.reason)}</p>}
    {off.length > 0 && <div className="agent-turn-on"><p>{t(windows ? "agent.turnOnWindows" : "agent.turnOn")}</p>
      {off.map(words => <code key={words}>{agentCommand(windows, words)}</code>)}</div>}
    {!quiet && docker === "stopped" && <p>{t("agent.docker.look")} <code>systemctl status dorack-agent-docker</code></p>}
    <div className="agent-actions"><UpdateAction agent={{ ...agent, nodeName: name }} updates={updates} className="nf-btn" inPanel /></div>
  </section>;
}

export function AgentCheck({ setup, name, os, checkPort, replaces, onDisconnect }: {
  setup: AgentSetup; name: string; os: unknown; checkPort: boolean; replaces?: string; onDisconnect: () => void;
}) {
  const { t } = useTranslation();
  const { isAdmin } = useAuth();
  const { agent, code, busy } = setup;
  if (setup.loading) return <p role="status">{t(setup.unreachable ? "agent.unknown" : "agent.loading")}</p>;
  return <>
    {setup.unreachable && <p role="alert" className="node-monitor-error">{t("agent.unknown")}</p>}
    {agent && <Agent agent={agent} name={name} checkPort={checkPort} />}
    {!isAdmin && <p>{t("access.agent")}</p>}
    {isAdmin && agent && <div className="agent-actions">
      <button type="button" className="nf-btn" disabled={busy}
        onClick={() => { if (code) setup.stopReplacing(); else void setup.renew(); }}>
        {t(code ? "agent.keep" : "agent.reconnect")}</button>
      <button type="button" className="nf-btn agent-off" onClick={onDisconnect}>{t("agent.disconnect")}</button>
    </div>}
    {isAdmin && (!agent || code) && <Command setup={setup} name={name} os={os} />}
    {agent && code && <p>{t("agent.reconnectHint")}</p>}
    {!agent && replaces && <p>{t("agent.replaces", { method: replaces })}</p>}
    {setup.failed && <p role="alert" className="node-monitor-error">{t("agent.failed")}</p>}
  </>;
}
