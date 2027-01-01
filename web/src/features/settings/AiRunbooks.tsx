import { useEffect, useRef, useState } from "react";
import { nameOfLink } from "./ai-links";
import { useMcp } from "./McpScope";
import "./AiRunbooks.css";

type Mode = "off" | "propose" | "direct";
type Policy = { read: boolean; create: Mode; edit: Mode; auto: boolean; uids: string[]; exclude: string[]; pinned?: string[] };
type Review = { proof: string; docs: { uid: string; title: string; sections: {title: string; text: string}[] }[] };
type State = {
  revision: string; nodes: { uid: string; name: string }[]; policy: Policy | null; active: boolean; monitoring: boolean;
  history: { id: string; kind: "create" | "edit"; state: string; created: string; current: boolean;
    title: string; original: string; replacement: string }[];
};
type Props = { id?: string; link?: {app:string;name?:string|null;expires:string};
  api: <T>(path: string, body: object) => Promise<T>; update: () => void };
const empty: Policy = {read:false,create:"off",edit:"off",auto:false,uids:[],exclude:[]};
const primary = "settings-btn settings-btn--primary";
const toggle = (list: string[], id: string) => list.includes(id) ? list.filter(n => n !== id) : [...list,id];

export function AiRunbooks({ id, link, api, update }: Props) {
  const { t, time } = useMcp();
  const label = (key: string) => t("books." + key);
  const result = useRef<HTMLDivElement>(null);
  const [state,setState] = useState<State>();
  const [policy,setPolicy] = useState<Policy>(empty);
  const [review,setReview] = useState<Review>();
  const [password,setPassword] = useState("");
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [message,setMessage] = useState("");
  const [dirty,setDirty] = useState(false);
  const [search,setSearch] = useState("");
  const [confirm,setConfirm] = useState("");
  function replace(data: State) {
    setState(data);
    setPolicy(data.policy ?? {...empty,uids:id ? data.nodes.map(n=>n.uid) : []});
    setReview(undefined); setPassword(""); setDirty(false); setConfirm("");
  }
  useEffect(() => {
    let active = true;
    api<State>("/books",{id}).then(data => { if (active) replace(data); })
      .catch(() => { if (active) setError(t("ai.error")); });
    return () => { active = false; };
  }, [id,api]);
  useEffect(() => {
    if (error || message || review) result.current?.scrollIntoView({block:"nearest"});
  },[error,message,review]);
  function change(patch: Partial<Policy>) {
    setPolicy({...policy,...patch});
    setReview(undefined); setPassword(""); setMessage(""); setConfirm(""); setDirty(!!id);
  }
  async function act(action: string, body = {}) {
    if (busy) return;
    setBusy(true); setError(""); setMessage(""); setPassword(""); setConfirm("");
    try {
      const base = {id,revision:state?.revision};
      if (action === "preview") {
        setReview(await api<Review>("/books-preview",{...base,policy,...body}));
      } else {
        if (action !== "reload") await api("/books-"+action,{...base,...body});
        replace(await api<State>("/books",{id}));
        if (action !== "reload") setMessage(label(action === "apply" || action === "off" ? "refreshTools" : "done"));
        update();
      }
    } catch (err) {
      setReview(undefined);
      if (action === "review") setError(label("reviewFailed"));
      else setError(err instanceof Error && err.message==="changed" ? label("changed") : t("ai.error"));
    } finally { setBusy(false); }
  }
  const feedback = error && <div className="ai-buttons"><p className="settings-err" role="alert">{error}</p>
    <button className="settings-btn" disabled={busy} onClick={()=>void act("reload")}>{t("ai.again")}</button></div>;
  if (!state) return feedback || <p>…</p>;
  const editable = !id || state.active;
  const selected = new Set(policy.uids);
  const matches = state.nodes.filter(n=>n.name.toLowerCase().includes(search.trim().toLowerCase()));
  const excluded = new Set(policy.exclude);
  const count = review?.docs.filter(d=>!excluded.has(d.uid)).length ?? 0;
  const direct = policy.create === "direct" || policy.edit === "direct";
  function modes(key: "create" | "edit") {
    return <div className="ab-section">
      <strong>{label(key)}</strong>
      <div className="ab-modes" role="group" aria-label={label(key)}>
        {(["off","propose","direct"] as const).map(mode =>
          <button key={mode} aria-pressed={policy[key]===mode} disabled={key==="edit" && !policy.read}
            data-testid={"books-"+key+"-"+mode} onClick={()=>change({[key]:mode})}>{label(mode)}</button>)}
      </div>
      <small>{label(key === "edit" && !policy.read ? "needRead" : key+"Hint")}</small>
    </div>;
  }
  return <div className="ab" data-testid="books-panel" data-leave={busy ? "busy" : dirty ? "draft" : undefined}>
    <div className="sk-top">
      <div><h2 tabIndex={-1}>{link ? t("books.titleOf", { app: nameOfLink(t, link.app) }) : label("title")}</h2>
        {link && <p>{link.name ? t("aiToken.token") : "Remote MCP · " + id?.slice(0,8)} · {t("ai.until")} {time(Date.parse(link.expires))}</p>}</div>
      {id && state.policy && <button className="settings-btn mc-danger" disabled={busy}
        onClick={() => void act("off")}>{label("disable")}</button>}
    </div>
    {!id && <p className="sk-info">{label("demo")}</p>}
    {!editable && <p className="sk-warning">{label("inactive")}</p>}
    <fieldset disabled={busy || !editable} className="ab-grid">
      <section><h3>{label("tasks")}</h3>
        <div className="sk-block">
          <div className="ab-section">
            <label className="ab-line"><strong>{label("read")}</strong>
              <input type="checkbox" className="ab-switch" role="switch" data-testid="books-read"
                checked={policy.read} onChange={()=>change(policy.read ? {read:false,edit:"off",auto:false} : {read:true})} /></label>
            <small>{label("readHint")}</small>
          </div>
          {modes("create")}{modes("edit")}
        </div>
      </section>
      <section><h3>{label("targets")}</h3>
        <div className="sk-block">
          <div className="ab-section">
            <details open={!selected.size || undefined} className="ab-nodes">
              <summary>{label("nodes")} · {selected.size} / {state.nodes.length}</summary>
              <input type="search" className="ab-input" value={search} onChange={e=>setSearch(e.target.value)}
                placeholder={label("search")} aria-label={label("search")} />
              <div className="ai-buttons">
                <button className="settings-btn" data-testid="books-add" disabled={!matches.length}
                  onClick={()=>change({uids:[...new Set([...selected,...matches.map(n=>n.uid)])]})}>{label("add")} · {matches.length}</button>
                <button className="settings-btn" onClick={()=>change({uids:[]})}>{t("ai.clear")}</button>
              </div>
              <div className="ab-list">{matches.map(n=><label key={n.uid}>
                <input type="checkbox" checked={selected.has(n.uid)}
                  onChange={()=>change({uids:toggle(policy.uids,n.uid)})}/>{n.name}</label>)}</div>
            </details>
            <div className="ab-tags">{state.nodes.filter(n=>selected.has(n.uid)).slice(0,6).map(n=>
              <span key={n.uid}>{n.name}</span>)}{selected.size>6 && <span>+{selected.size-6}</span>}</div>
            <small>{label("scope")}</small>
          </div>
          <div className="ab-section">
            <label className="ab-line"><strong>{label("auto")}</strong>
              <input type="checkbox" role="switch" className="ab-switch" checked={policy.auto} disabled={!policy.read}
                onChange={()=>change({auto:!policy.auto})}/></label>
            <small>{label(!policy.read ? "readDisabled" : policy.auto ? "automatic" : "fixed")}</small>
            {policy.read && !policy.auto && policy.create !== "off" && <small>{label("includeCreated")}</small>}
          </div>
          <div className="ab-section"><strong>{label("exclude")} · {excluded.size}</strong>
            <small>{label("excludeHint")}</small></div>
        </div>
      </section>
    </fieldset>
    <p className={direct ? "sk-warning" : "sk-info"}>
      {label(direct ? "directHint" : "proposeHint")}{direct && " " + label("clientApproval")}{direct && state.monitoring && " " + t("aiMonitoring.direct")}{direct && link?.name && " " + t("aiToken.direct")}
    </p>
    <div className="ab-result" ref={result}>
    {message && <p role="status">{message}</p>}
    {feedback}
    {review && <section className="ab-review" data-testid="books-review">
      <h3>{label("visible")} · {count}</h3>
      <small>{label("caution")}</small>
      {policy.read && !review.docs.length && <p>{label("empty")}</p>}
      {review.docs.map(d=><div className="ab-doc" key={d.uid}>
        <details><summary>{d.title}</summary>{d.sections.map((s,i)=><div key={i}>
          <strong>{s.title}</strong><p>{s.text}</p></div>)}</details>
        <label><input type="checkbox" checked={excluded.has(d.uid)} disabled={busy}
          onChange={()=>{
            const next = { ...policy,exclude:toggle(policy.exclude,d.uid) };
            change(next);
            void act("preview",{policy:next});
          }}/>{label("exclude")}</label>
      </div>)}
    </section>}
    {editable && <div className="ai-buttons ab-footer">
      {dirty && <button className="settings-btn" disabled={busy} onClick={()=>replace(state)}>{t("runbook.ui.cancel")}</button>}
      {review && state.active ? <>
        <input className="ab-input" aria-label={t("ai.password")} placeholder={t("ai.password")} type="password"
          autoComplete="current-password" data-leave={password ? "draft" : undefined} value={password} onChange={e=>setPassword(e.target.value)}/>
        <button className={primary} disabled={busy || !password} data-testid="books-apply"
          onClick={()=>void act("apply",{proof:review.proof,password,policy})}>{label("apply")}</button>
      </> : <button className={primary} disabled={busy || !selected.size || (!policy.read && policy.create==="off")}
        onClick={()=>void act("preview")} data-testid="books-preview">{t("ai.preview")}</button>}
    </div>}
    </div>
    {id && <section className="ab-history">
      <div className="ab-line"><h3>{label("history")}</h3>
        <button className="settings-btn" disabled={dirty || busy} onClick={()=>void act("reload")}>{t("ai.again")}</button></div>
      {!state.history.length && <p>{label("noHistory")}</p>}
      {state.history.map(h=><details key={h.id}>
        <summary>{label(h.state)} · {label(h.kind)} · {h.title} · {time(Date.parse(h.created))}</summary>
        {h.original && <p><b>− </b>{h.original}</p>}
        <p><b>+ </b>{h.replacement}</p>
        <div className="ai-buttons">
          {(h.state === "pending" ? h.current && state.active ? ["reject","approve"] : ["reject"]
            : h.state === "applied" && h.kind === "edit" ? ["undo"] : []).map(decision=>
            <button key={decision} disabled={dirty || busy} className="settings-btn" onClick={()=>{
              if (confirm === h.id+decision) void act("review",{change:h.id,decision});
              else setConfirm(h.id+decision);
            }}>{label(decision)}{confirm===h.id+decision && " · "+t("ai.confirm")}</button>)}
        </div>
      </details>)}
    </section>}
  </div>;
}
