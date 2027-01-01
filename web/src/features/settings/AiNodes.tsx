// What an AI connection may change of the nodes, and what it has changed.
// Nothing is allowed at first, and applying it takes the password.

import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Gap } from "@/components/Gap";
import { agentAddress } from "../../../../api/src/agents/command";
import { KINDS, type Edit, type Kind, type Mode, type NodePolicy } from "../../../../api/src/ai-nodes/rules";
import { useShown } from "../ai-changes/AiChanges";
import { AllowedOption } from "../lab/AgentUpdate";
import { nameOfLink } from "./ai-links";
import { useMcp } from "./McpScope";
import "./AiRunbooks.css";
import "./AiMonitoring.css";
import "./AiNodes.css";

type Node = { uid: string; name: string };
type Group = { id: string; kind: Kind; state: string; direct: boolean; at: string; undo: boolean; items: { name: string; uid: string | null; change: Edit; before: (Edit & { links?: number }) | null }[] };
type State = { revision: string; policy: NodePolicy | null; active: boolean; nodes: Node[]; added: Node[]; history: Group[]; names: Record<string, string> };
type Props = { id?: string; link?: { app: string; name?: string | null; expires: string }; api: <T>(path: string, body: object) => Promise<T>; update: () => void };
const MODES = ["off", "propose", "direct"] as const, FEW = 10;
const nothing = (): NodePolicy => ({ create: "off", edit: "off", delete: "off", install: "off", ip: false, uids: [], install_options: { url: agentAddress(location.origin)?.local ? "" : location.origin, docker: false, processes: true, updates: true } });

export function AiNodes({ id, link, api, update }: Props) {
  const { t, time } = useMcp();
  const label = (key: string, values = {}) => t("aiNodes." + key, values);
  const query = useQuery({ queryKey: ["ai-nodes", id ?? ""], queryFn: () => api<State>("/nodes", { id }), retry: false, refetchOnWindowFocus: false });
  const state = query.data;
  // The draft belongs to the revision that it was made from.
  const [draft, setDraft] = useState<{ policy: NodePolicy; revision: string } | null>(null);
  const [search, setSearch] = useState(""), [asking, setAsking] = useState(false), [password, setPassword] = useState(""), [busy, setBusy] = useState(false);
  const [error, setError] = useState(""), [message, setMessage] = useState(""), [sure, setSure] = useState(""), [all, setAll] = useState(false), [opened, setOpened] = useState(false);
  const field = useRef<HTMLInputElement>(null), result = useRef<HTMLDivElement>(null);
  const shown = useShown(state?.names);
  useEffect(() => { if (asking) field.current?.focus(); }, [asking]);
  useEffect(() => { if (error || message) result.current?.scrollIntoView({ block: "nearest" }); }, [error, message]);
  const again = <div className="ai-buttons"><p className="settings-err" role="alert">{error || t("ai.error")}</p>
    {!asking && <button className="settings-btn" disabled={busy} onClick={() => { setDraft(null); setError(""); void query.refetch(); }}>{t("ai.again")}</button>}</div>;
  if (!state) return query.isError ? again : <p>…</p>;

  const there = new Set(state.nodes.map(node => node.uid)), stored = state.policy && { ...state.policy, uids: state.policy.uids.filter(uid => there.has(uid)) };
  const saved = stored ?? nothing(), policy = draft?.policy ?? saved, picked = new Set(policy.uids), options = policy.install_options;
  const editable = !id || state.active, dirty = !!draft && JSON.stringify({ ...policy, uids: [...policy.uids].sort() }) !== JSON.stringify({ ...saved, uids: [...saved.uids].sort() });
  function change(patch: Partial<NodePolicy>) {
    setDraft({ policy: { ...policy, ...patch }, revision: draft?.revision ?? state!.revision });
    setMessage(""); setError("");
  }
  const choose = (key: "docker" | "processes" | "updates") => (on: boolean) => change({ install_options: { ...options, [key]: on } });
  async function act(action: "off" | "apply" | "undo", body = {}) {
    if (busy) return;
    setBusy(true); setError(""); setMessage(""); setSure("");
    try {
      await api("/nodes-" + action, { id, revision: draft?.revision ?? state?.revision, ...body });
      if (action !== "undo") { setDraft(null); setAsking(false); setPassword(""); }
      await query.refetch();
      setMessage(action === "apply" ? t("aiMonitoring.applied") : label(action === "off" ? "turnedOff" : "undone"));
      update();
    } catch (err) {
      const why = err instanceof Error ? err.message : "";
      setPassword("");
      setError(action === "undo" && why === "changed" ? label("undoFailed") : why === "reauth" || why === "limit" || why === "changed" ? t("aiMonitoring." + why) : t("ai.error"));
      if (why === "reauth") field.current?.focus();
    } finally { setBusy(false); }
  }
  const words = search.trim().toLowerCase(), matches = state.nodes.filter(node => node.name.toLowerCase().includes(words));
  const target = agentAddress(options.url), some = KINDS.some(kind => policy[kind] !== "off"), install = policy.install !== "off";
  const ready = some && (!!picked.size || policy.create !== "off") && (policy.install !== "direct" || !!target) && (!options.url.trim() || !!target);
  const chosen = state.nodes.filter(node => picked.has(node.uid)), open = target?.plain && !target.local;

  const modes = (kind: Kind) => <div className="ab-section" key={kind}>
    <strong>{label("kind." + kind)}</strong>
    <div className="ab-modes" role="group" aria-label={label("kind." + kind)}>
      {MODES.map((mode: Mode) => <button key={mode} aria-pressed={policy[kind] === mode} data-testid={`nodes-${kind}-${mode}`} onClick={() => { change({ [kind]: mode }); if (kind === "install" && mode === "direct" && !target) setOpened(true); }}>
        {mode === "direct" ? label("direct." + kind) : t("books." + mode)}</button>)}
    </div>
    <small>{label("hint." + (kind === "install" && policy.install === "propose" ? "ask" : kind))}</small>
    {kind === "install" && install && <details className="an-options" data-testid="nodes-options" open={opened} onToggle={event => setOpened(event.currentTarget.open)}><summary>{label("options")}</summary>
      <div>
        <label className="an-address">{t("agent.address")}<input className="ab-input" type="url" autoComplete="off" spellCheck={false} placeholder="https://dorack.example.com" value={options.url} aria-invalid={!!options.url.trim() && !target}
          onChange={event => change({ install_options: { ...options, url: event.target.value } })} /></label>
        {!target ? <p role="alert">{t("agent.addressInvalid")}</p> : (target.local || target.plain) && <p>{t(target.local ? "agent.addressLocal" : "agent.addressPlain")}</p>}
        <AllowedOption name="docker" checked={options.docker} onChange={choose("docker")} />
        <AllowedOption name="processes" checked={options.processes} onChange={choose("processes")} />
        <AllowedOption name="updates" checked={options.updates && !open} disabled={open} why={open ? t("agent.updates.http") : undefined} onChange={choose("updates")} />
      </div>
    </details>}
  </div>;

  // What happened, and to which. A single change says from what to what.
  function describe({ kind, items }: Group) {
    const [{ name, change, before }] = items, fields = (["name", "parent", "ip", "tags"] as const).filter(field => field in change);
    if (kind === "edit" && items.length === 1) return [label("log.edit_field", { name, fields: fields.map(field => label("field." + field)).join(" · ") }), fields.map(field => `${shown(field, before?.[field])} → ${shown(field, change[field])}`).join(" · ")];
    const links = kind === "delete" ? items.reduce((sum, item) => sum + (item.before?.links ?? 0), 0) : 0;
    return [label("log." + kind, { count: items.length }), items.map(item => item.name).join(", ") + (links ? " · " + label("log.links", { count: links }) : "")];
  }
  const stateOf = (group: Group) => label("state." + (group.state === "applied" ? group.kind === "install" ? "connected" : group.direct ? "direct" : "approved" : group.state === "waiting" ? "connecting" : group.state === "pending" && group.kind === "install" ? "toInstall" : group.state));
  const log = all ? state.history : state.history.slice(0, FEW);
  return <div className="ab" data-testid="nodes-panel" data-leave={busy ? "busy" : id && dirty ? "draft" : undefined}>
    <div className="sk-top">
      <div><h2 tabIndex={-1}>{link ? label("titleOf", { app: nameOfLink(t, link.app) }) : label("title")}</h2>
        {link && <p>{link.name ? t("aiToken.token") : "Remote MCP · " + id?.slice(0, 8)} · {t("ai.until")} {time(Date.parse(link.expires))}</p>}</div>
      {id && state.policy && <button className="settings-btn mc-danger" data-testid="nodes-off" disabled={busy} onClick={() => void act("off")}>{t("aiMonitoring.allOff")}</button>}
    </div>
    {!id && <p className="sk-info">{t("books.demo")}</p>}
    {!editable && <p className="sk-warning">{t("aiMonitoring.inactive")}</p>}
    <fieldset disabled={busy || !editable} className="ab-grid an-grid">
      <section><h3>{t("books.tasks")}</h3><div className="sk-block">{KINDS.map(modes)}</div></section>
      <section><h3>{label("targets")}</h3><div className="sk-block">
        <div className="ab-section">
          <details className="ab-nodes" data-testid="nodes-targets"><summary>{label("which")} · {picked.size} / {state.nodes.length}</summary>
            <input type="search" className="ab-input" value={search} onChange={event => setSearch(event.target.value)} placeholder={t("books.search")} aria-label={t("books.search")} />
            <div className="ai-buttons">
              <button className="settings-btn" data-testid="nodes-add" disabled={!matches.length} onClick={() => change({ uids: [...new Set([...picked, ...matches.map(node => node.uid)])] })}>{t("books.add")} · {matches.length}</button>
              <button className="settings-btn" onClick={() => change({ uids: [] })}>{t("ai.clear")}</button>
            </div>
            <div className="ab-list">{matches.map(node => <label key={node.uid}><input type="checkbox" checked={picked.has(node.uid)}
              onChange={() => change({ uids: picked.has(node.uid) ? policy.uids.filter(uid => uid !== node.uid) : [...policy.uids, node.uid] })} />{node.name}</label>)}</div>
          </details>
          <div className="ab-tags">{chosen.slice(0, 6).map(node => <span key={node.uid}>{node.name}</span>)}{chosen.length > 6 && <span>+{chosen.length - 6}</span>}</div>
          <small>{label("whichHint")}</small>
        </div>
        <div className="ab-section">
          <label className="ab-line"><strong>{label("ip")}</strong><input type="checkbox" className="ab-switch" role="switch" data-testid="nodes-ip" checked={policy.ip} aria-describedby="an-ip" onChange={() => change({ ip: !policy.ip })} /></label>
          <small id="an-ip">{label("ipHint")}</small>
        </div>
        <div className="ab-section"><strong>{label("never")}</strong><small>{label("neverList")}</small></div>
      </div></section>
    </fieldset>
    <div className="am-end">
      <p>{label("caution")}{link?.name && KINDS.some(kind => policy[kind] === "direct") && <><Gap />{t("aiToken.direct")}</>}</p>
      {editable && id && (asking ? <form className="ai-buttons" onSubmit={event => { event.preventDefault(); void act("apply", { policy, password }); }}>
        <input ref={field} className="ab-input" type="password" autoComplete="current-password" aria-label={t("ai.password")} placeholder={t("ai.password")} data-leave={password ? "draft" : undefined}
          value={password} onChange={event => setPassword(event.target.value)} />
        <button type="button" className="settings-btn" disabled={busy} onClick={() => { setAsking(false); setPassword(""); setError(""); }}>{t("runbook.ui.cancel")}</button>
        <button className="settings-btn settings-btn--primary" data-testid="nodes-apply" disabled={busy || !password || !ready}>{t("aiMonitoring.apply")}</button>
      </form> : <button className="settings-btn settings-btn--primary" data-testid="nodes-ask" disabled={busy || !ready || !dirty} onClick={() => { setAsking(true); setMessage(""); setError(""); }}>{t("aiMonitoring.ask")}</button>)}
    </div>
    <div className="ab-result" ref={result}>{message && <p role="status">{message}</p>}{error && again}</div>
    {id && <section className="ab-history an-log" data-testid="nodes-history">
      <div className="ab-line"><h3>{t("books.history")}</h3></div>
      {!log.length && <p>{label("noHistory")}</p>}
      {log.map(group => { const [title, detail] = describe(group); return <div className="ab-doc" key={group.id} data-kind={group.kind} data-state={group.state}>
        <span><strong>{title}</strong>{detail && <small>{detail}</small>}</span>
        <div><span>{time(Date.parse(group.at), false, true)} · {stateOf(group)}</span>
          {group.undo && <button className="settings-btn" disabled={busy || dirty} onClick={() => { if (sure === group.id) void act("undo", { change: group.id }); else setSure(group.id); }}>{label("undo")}{sure === group.id && " · " + t("ai.confirm")}</button>}</div>
      </div>; })}
      {!all && state.history.length > FEW && <button className="am-more" onClick={() => setAll(true)}>{t("aiMonitoring.more", { count: state.history.length - FEW })}</button>}
    </section>}
  </div>;
}
