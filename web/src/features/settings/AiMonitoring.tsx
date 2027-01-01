// What an AI connection may read of the monitoring: which kinds of things, and
// of which servers. Nothing is on at first, and applying it takes the password.

import { useEffect, useRef, useState } from "react";
import { nameOfLink } from "./ai-links";
import { useMcp } from "./McpScope";
import "./AiRunbooks.css";
import "./AiMonitoring.css";

const KINDS = ["usage", "events", "processes"] as const;
type Policy = Record<typeof KINDS[number], boolean> & { uids: string[] };
type Node = { uid: string; name: string; server: boolean };
type State = { revision: string; policy: Policy | null; active: boolean; direct: boolean; nodes: Node[]; reads: { count: number; latest: { tool: string; at: string }[] } };
type Props = { id?: string; link?: { app: string; name?: string | null; expires: string }; api: <T>(path: string, body: object) => Promise<T>; update: () => void };
const nothing: Policy = { usage: false, events: false, processes: false, uids: [] };
const FEW = 6, SEARCH = 12;

export function AiMonitoring({ id, link, api, update }: Props) {
  const { t, time } = useMcp();
  const label = (key: string, values = {}) => t("aiMonitoring." + key, values);
  const [state, setState] = useState<State>();
  const [policy, setPolicy] = useState(nothing);
  const [all, setAll] = useState(false);
  const [search, setSearch] = useState("");
  const [asking, setAsking] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const field = useRef<HTMLInputElement>(null), result = useRef<HTMLDivElement>(null);
  function replace(data: State) {
    const there = new Set(data.nodes.map(node => node.uid));
    setState(data);
    setPolicy(data.policy ? { ...data.policy, uids: data.policy.uids.filter(uid => there.has(uid)) } : nothing);
    setAsking(false); setPassword("");
  }
  useEffect(() => {
    let live = true;
    api<State>("/monitoring", { id }).then(data => { if (live) replace(data); }).catch(() => { if (live) setError(t("ai.error")); });
    return () => { live = false; };
  }, [id, api]);
  useEffect(() => { if (asking) field.current?.focus(); }, [asking]);
  useEffect(() => { if (error || message) result.current?.scrollIntoView({ block: "nearest" }); }, [error, message]);
  function change(patch: Partial<Policy>) {
    const next = { ...policy, ...patch };
    // The name of a process comes with one of the others.
    setPolicy({ ...next, processes: next.processes && (next.usage || next.events) });
    setMessage(""); setError("");
  }
  async function act(action: "off" | "apply" | "again") {
    if (busy) return;
    setBusy(true); setError(""); setMessage("");
    try {
      if (action !== "again") await api("/monitoring-" + action, { id, revision: state?.revision, ...(action === "apply" && { policy, password, zone: Intl.DateTimeFormat().resolvedOptions().timeZone }) });
      replace(await api<State>("/monitoring", { id }));
      if (action !== "again") setMessage(label(action === "off" ? "turnedOff" : "applied"));
      update();
    } catch (err) {
      const why = err instanceof Error ? err.message : "";
      setPassword("");
      setError(why === "reauth" || why === "limit" || why === "changed" ? label(why) : t("ai.error"));
      if (why === "reauth") field.current?.focus();
    } finally { setBusy(false); }
  }
  const problem = error && <div className="ai-buttons"><p className="settings-err" role="alert">{error}</p>
    {!asking && <button className="settings-btn" disabled={busy} onClick={() => void act("again")}>{t("ai.again")}</button>}</div>;
  if (!state) return problem || <p>…</p>;

  const editable = !id || state.active, picked = new Set(policy.uids), saved = state.policy ?? nothing;
  const dirty = KINDS.some(kind => saved[kind] !== policy[kind]) || [...saved.uids].sort().join() !== [...policy.uids].sort().join();
  const words = search.trim().toLowerCase(), matches = state.nodes.filter(node => node.name.toLowerCase().includes(words));
  // Servers first. Whatever else is checked comes below them, under its own name.
  const ordered = [...matches.filter(node => node.server), ...matches.filter(node => !node.server)], shown = all ? ordered : ordered.slice(0, FEW);
  const amount = (server: boolean) => `${state.nodes.filter(node => node.server === server && picked.has(node.uid)).length} / ${state.nodes.filter(node => node.server === server).length}`;
  const others = state.nodes.some(node => !node.server), everything = matches.length > 0 && matches.every(node => picked.has(node.uid));
  const row = (node: Node) => <label key={node.uid} className="am-node"><input type="checkbox" checked={picked.has(node.uid)}
    onChange={() => change({ uids: picked.has(node.uid) ? policy.uids.filter(uid => uid !== node.uid) : [...policy.uids, node.uid] })} /><span>{node.name}</span></label>;
  const ready = !!policy.uids.length && (policy.usage || policy.events);
  return <div className="ab" data-testid="monitoring-panel" data-leave={busy ? "busy" : id && dirty ? "draft" : undefined}>
    <div className="sk-top">
      <div><h2 tabIndex={-1}>{link ? label("titleOf", { app: nameOfLink(t, link.app) }) : label("title")}</h2>
        {link && <p>{link.name ? t("aiToken.token") : "Remote MCP · " + id?.slice(0, 8)} · {t("ai.until")} {time(Date.parse(link.expires))}</p>}</div>
      {id && state.policy && <button className="settings-btn mc-danger" data-testid="monitoring-off" disabled={busy} onClick={() => void act("off")}>{label("allOff")}</button>}
    </div>
    {!id && <p className="sk-info">{t("books.demo")}</p>}
    {!editable && <p className="sk-warning">{label("inactive")}</p>}
    <fieldset disabled={busy || !editable} className="ab-grid am-grid">
      <section><div className="ab-line am-head"><h3>{label("what")}</h3></div>
        <div className="sk-block">
          {KINDS.map(kind => <div className="ab-section" key={kind}>
            <label className="ab-line"><strong>{label(kind)}</strong>
              <input type="checkbox" className="ab-switch" role="switch" data-testid={"monitoring-" + kind} checked={policy[kind]} aria-describedby={"am-" + kind}
                disabled={kind === "processes" && !policy.usage && !policy.events} onChange={() => change({ [kind]: !policy[kind] })} /></label>
            <small id={"am-" + kind}>{label(kind + "Hint")}</small>
          </div>)}
        </div>
      </section>
      <section>
        <div className="ab-line am-head"><h3>{label("servers")} {amount(true)}</h3>
          {state.nodes.length > 1 && <button className="am-all" data-testid="monitoring-all" disabled={!matches.length}
            onClick={() => { const these = new Set(matches.map(node => node.uid)); change({ uids: everything ? policy.uids.filter(uid => !these.has(uid)) : [...new Set([...policy.uids, ...these])] }); }}>{label(everything ? "none" : "all")}</button>}</div>
        <div className="sk-block am-list">
          {all && state.nodes.length > SEARCH && <input type="search" className="ab-input" value={search} onChange={event => setSearch(event.target.value)} placeholder={t("books.search")} aria-label={t("books.search")} />}
          <div className="am-nodes" data-testid="monitoring-nodes">
            {shown.filter(node => node.server).map(row)}
            {others && shown.some(node => !node.server) && <p className="am-group">{label("others")} {amount(false)}</p>}
            {shown.filter(node => !node.server).map(row)}
            {!state.nodes.length && <p>{label("noServers")}</p>}
            {!!state.nodes.length && !matches.length && <p>{t("restricted.noMatch")}</p>}
          </div>
          {!all && ordered.length > FEW && <button className="am-more" data-testid="monitoring-more" onClick={() => setAll(true)}>{label("more", { count: ordered.length - FEW })}</button>}
        </div>
      </section>
    </fieldset>
    <div className="sk-warning"><p>{label("leaves")}</p>{state.direct && <p data-testid="monitoring-direct"><strong>{label("direct")}</strong></p>}</div>
    <div className="am-end">
      <p>{label("never")}</p>
      {editable && id && (asking ? <form className="ai-buttons" onSubmit={event => { event.preventDefault(); void act("apply"); }}>
        <input ref={field} className="ab-input" type="password" autoComplete="current-password" aria-label={t("ai.password")} placeholder={t("ai.password")} data-leave={password ? "draft" : undefined}
          value={password} onChange={event => setPassword(event.target.value)} />
        <button type="button" className="settings-btn" disabled={busy} onClick={() => { setAsking(false); setPassword(""); setError(""); }}>{t("runbook.ui.cancel")}</button>
        <button className="settings-btn settings-btn--primary" data-testid="monitoring-apply" disabled={busy || !password || !ready}>{label("apply")}</button>
      </form> : <button className="settings-btn settings-btn--primary" data-testid="monitoring-ask" disabled={busy || !ready || !dirty} onClick={() => { setAsking(true); setMessage(""); setError(""); }}>{label("ask")}</button>)}
    </div>
    <div className="ab-result" ref={result}>{message && <p role="status">{message}</p>}{problem}</div>
    {id && <details className="am-reads" data-testid="monitoring-reads">
      <summary>{label("reads", { count: state.reads.count })}</summary>
      {state.reads.latest.length ? <ul>{state.reads.latest.map((read, i) => <li key={i}><span>{label("tool." + read.tool)}</span><time dateTime={read.at}>{time(Date.parse(read.at), false, true)}</time></li>)}</ul> : <p>{label("noReads")}</p>}
    </details>}
  </div>;
}
