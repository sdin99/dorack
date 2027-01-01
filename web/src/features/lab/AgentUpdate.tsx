import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CodeInput } from "@/features/auth/CodeInput";
import { fetchTwoFactor } from "@/features/auth/two-factor";
import "@/features/auth/two-factor.css";
import { useAuth } from "@/lib/auth/AuthProvider";
import { copyText } from "@/lib/copy-text";
import { fetchAgentUpdates, updateAgents, UpdateRefused, type AgentView } from "@/lib/data-source/api";
import { AGENT_VERSION, wayToUpdate } from "../../../../api/src/agents/release";
import { heard, isWindows, updateCommand, type Allowed } from "./agent";
import "./AgentUpdate.css";

type Named = AgentView & { nodeName: string };
export const updatesKey = ["agent-updates"];

export function useUpdates() {
  const { isAdmin: enabled } = useAuth();
  const { data: batch } = useQuery({ queryKey: updatesKey, queryFn: fetchAgentUpdates, refetchInterval: 5000, enabled });
  const { data: second } = useQuery({ queryKey: ["two-factor"], queryFn: fetchTwoFactor, enabled });
  return { batch: batch ?? null, second: second && !!second.enabledAt };
}
export type Updates = ReturnType<typeof useUpdates>;

// The host does not take a version again for a day after it did not work there.
const DAY = 24 * 3600_000, CAME_BACK = ["stopped", "silent", "failed_before"];
/** How the last try ended, while it still matters. */
export function failureOf({ lastUpdate: last, ...agent }: AgentView) {
  if (last?.state !== "failed" || last.version !== AGENT_VERSION || !wayToUpdate(agent)) return null;
  return { reason: last.reason ?? "error", waits: CAME_BACK.includes(last.reason ?? "") && Date.now() - Date.parse(last.at) < DAY };
}
export const canUpdate = (agent: AgentView) => wayToUpdate(agent) === "button" && heard(agent) && agent.state !== "duplicate" && !failureOf(agent)?.waits;

/** The one button that helps this host now, if any. */
export function UpdateAction({ agent, updates, className = "settings-btn", inPanel = false }: {
  agent: Named; updates: Updates; className?: string; inPanel?: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [open, setOpen] = useState<"ask" | "command" | null>(null);
  const way = wayToUpdate(agent), close = () => setOpen(null);
  const { isAdmin } = useAuth();
  const button = !isAdmin || !way || updates.batch?.running || !heard(agent) ? null
    : way === "command" ? <button type="button" className={className} aria-label={inPanel ? undefined : t("agent.update.commandNode", { name: agent.nodeName })}
        onClick={() => setOpen("command")}>{t(inPanel ? "agent.update.commandLong" : "agent.update.command")}</button>
    : updates.second === false ? inPanel && <button type="button" className={className} onClick={() => navigate("/settings/account")}>{t("agent.update.setSecond")}</button>
    : updates.second && canUpdate(agent) && <button type="button" className={className} aria-label={inPanel ? undefined : t("agent.update.doNode", { name: agent.nodeName })}
        onClick={() => setOpen("ask")}>{inPanel ? t("agent.update.to", { version: AGENT_VERSION }) : t(failureOf(agent) ? "agent.update.again" : "agent.update.do")}</button>;
  return <>
    {button}
    {open === "ask" && <UpdateDialog agents={[agent]} onClose={close} />}
    {open === "command" && <CommandDialog agent={agent} onClose={close} />}
  </>;
}

// Opened from within a form as well, so it does not belong to what is around it.
export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null), id = useId();
  useEffect(() => {
    ref.current?.showModal();
    // Where there is a code to type, that comes first, whatever is above it.
    ref.current?.querySelector<HTMLElement>(".tf-code-input")?.focus();
  }, []);
  return createPortal(<dialog ref={ref} className="tf-dialog agent-update" aria-labelledby={id} onClose={onClose}
    onKeyDown={e => e.stopPropagation()} onClick={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()}>
    <h2 id={id}>{title}</h2>{children}
  </dialog>, document.body);
}

/** What is about to be updated, and the code that it takes. */
export function UpdateForm({ send, onSent, onRefused, onClose, unavailable = "agent.update.error.unavailable", children }: {
  send: (code: string) => Promise<void>; onSent: () => unknown; onRefused: () => void; onClose: () => void; unavailable?: string; children: React.ReactNode;
}) {
  const { t } = useTranslation();
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || code.length < 6) return;
    setBusy(true);
    setError("");
    try {
      await send(code);
      await onSent();
    } catch (e) {
      const { code: why, left } = e instanceof UpdateRefused ? e : { code: "unreachable", left: undefined };
      const known = ["code_invalid", "code_used", "code_unreadable", "two_factor_off", "version", "running"];
      setError(t(why === "unavailable" ? unavailable : "agent.update.error." + (known.includes(why) ? why : "unreachable"), { count: left }));
      setCode("");
      setBusy(false);
      input.current?.focus();
      onRefused();
    }
  }
  return <form onSubmit={submit}>
    {children}
    <label className="tf-field">{t("agent.update.code")}
      <CodeInput ref={input} recovery={false} className="settings-input" value={code} onChange={setCode} autoFocus required /></label>
    {error && <p role="alert" className="settings-err">{error}</p>}
    <div className="tf-actions">
      <button type="button" className="settings-btn" onClick={onClose}>{t("action.cancel")}</button>
      <button className="settings-btn settings-btn--primary" disabled={busy || code.length < 6}>{t("agent.update.do")}</button>
    </div>
  </form>;
}

export function UpdateDialog({ agents, onClose }: { agents: Named[]; onClose: () => void }) {
  const { t } = useTranslation();
  const client = useQueryClient(), again = () => client.invalidateQueries({ queryKey: updatesKey });
  return <Dialog title={t("agent.update.title")} onClose={onClose}>
    <UpdateForm send={code => updateAgents(agents.map(agent => agent.id), AGENT_VERSION, code)} onSent={() => again().then(onClose)} onRefused={() => void again()} onClose={onClose}>
      <p>{t("agent.update.confirm", { count: agents.length, version: AGENT_VERSION })}</p>
      <ul className="agent-update-list" tabIndex={agents.length > 5 ? 0 : undefined}>{agents.map(agent =>
        <li key={agent.id}><b>{agent.nodeName}</b><span>{agent.version} → {AGENT_VERSION}</span></li>)}</ul>
      <p>{t("agent.update.confirmHint")}</p>
    </UpdateForm>
  </Dialog>;
}

export const CommandText = ({ text }: { text: string }) =>
  <code>{text.split(/( )/).map((word, i) => word.startsWith("-") ? <span key={i} className="agent-option">{word}</span> : word)}</code>;

export function AllowedOption({ name, checked, disabled, why, onChange }: {
  name: keyof Allowed; checked: boolean; disabled?: boolean; why?: string; onChange: (on: boolean) => void;
}) {
  const { t } = useTranslation();
  return <label className="agent-docker" data-option={name}><input type="checkbox" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} />
    <span>{t(`agent.${name}.include`)}<small>{why ?? t(`agent.${name}.why`)}</small></span></label>;
}

function CommandDialog({ agent, onClose }: { agent: Named; onClose: () => void }) {
  const { t } = useTranslation();
  const windows = isWindows(agent.host?.os), first = !agent.update, plain = agent.update?.state === "http";
  const [allowed, setAllowed] = useState<Allowed>({ processes: first && !windows, updates: first });
  const [copied, setCopied] = useState("");
  const choose = (name: keyof Allowed) => (on: boolean) => { setAllowed({ ...allowed, [name]: on }); setCopied(""); };
  const command = updateCommand(windows, allowed);
  return <Dialog title={t("agent.update.commandLong")} onClose={onClose}>
    <div className="agent-update-body">
      <p>{t(first ? "agent.update.first" : plain ? "agent.update.plainHint" : "agent.update.offHint")}</p>
      {first && <AllowedOption name="processes" checked={!!allowed.processes} onChange={choose("processes")} />}
      {!plain && <AllowedOption name="updates" checked={!!allowed.updates} why={windows ? t("agent.updates.whyWindows") : undefined} onChange={choose("updates")} />}
      <p>{t(windows ? "agent.update.runWindows" : "agent.update.run", { name: agent.nodeName })}</p>
      <pre tabIndex={0} aria-label={t("agent.update.commandLong")}><CommandText text={command} /></pre>
      <p role="status">{copied && t(copied)}</p>
    </div>
    <div className="tf-actions">
      <button type="button" className="settings-btn" onClick={onClose}>{t("action.close")}</button>
      <button type="button" className="settings-btn settings-btn--primary" onClick={async event => {
        try { await copyText(command, event.currentTarget); setCopied("agent.copied"); }
        catch { setCopied("agent.copyFailed"); }
      }}>{t("agent.copy")}</button>
    </div>
  </Dialog>;
}

