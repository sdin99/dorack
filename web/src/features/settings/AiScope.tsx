import { useMemo, useState, type ReactNode } from "react";
import { Dropdown } from "@/components/Dropdown";
import type { ApiNode } from "@/lib/data-source/api";
import type { Summary } from "@/lib/data-source/summary-keys";
import { useMcp } from "./McpScope";
import { day, statuses } from "./mcp-sample";

export interface ScopeReview {
  labels: Pick<ApiNode, "id" | "uid" | "name">[];
  summary: Summary;
  proof: string;
  overlap: boolean;
  expires: number;
}

type Picking = { nodes: ApiNode[]; selected: Set<string>; select: (next: Set<string>) => void };
/** To find nodes by name, branch and type, and take them in one by one or together. */
export function NodePicker({ nodes, selected, select, children: below }: Picking & { children?: (only: ReactNode, clear: () => void) => ReactNode }) {
  const { t } = useMcp();
  const [query, search] = useState("");
  const [parent, branch] = useState("");
  const [type, filter] = useState("");
  const [only, setOnly] = useState(false);
  const { groups, types, children } = useMemo(() => {
    const children = new Map<string, string[]>();
    for (const { id, parentId } of nodes) {
      if (!parentId) continue;
      if (!children.has(parentId)) children.set(parentId, []);
      children.get(parentId)!.push(id);
    }
    return { groups: nodes.filter(n => children.has(n.id)), children,
      types: [...new Set(nodes.map(n => n.type))].sort() };
  }, [nodes]);
  const matches = useMemo(() => {
    const ids = new Set([parent]);
    if (parent) for (const id of ids) for (const child of children.get(id) ?? []) ids.add(child);
    const term = query.trim().toLowerCase();
    return nodes.filter(n => (!only || selected.has(n.uid)) && (!parent || ids.has(n.id)) &&
      (!type || type === n.type) && (n.id + " " + n.name).toLowerCase().includes(term));
  }, [query, nodes, children, parent, type, only, selected]);
  function change(rows: ApiNode[], add: boolean) {
    const next = new Set(selected);
    for (const n of rows) if (add) next.add(n.uid); else next.delete(n.uid);
    select(next);
  }
  return <>
    <section className="sk-pick">
      <input type="search" className="settings-input" data-testid="ai-search" value={query}
        onChange={e => search(e.target.value)} onKeyDown={e => { if (e.key === "Enter") e.preventDefault(); }} aria-label={t("ai.search")} placeholder={t("ai.search")} />
      <div className="ai-filters">
        <Dropdown testId="ai-branch" value={parent} ariaLabel={t("ai.tree")} onChange={branch}
          options={[{ value: "", label: t("ai.allTree") }, ...groups.map(n => ({ value: n.id,
            label: n.name, description: n.id }))]} />
        <Dropdown testId="ai-type" value={type} ariaLabel={t("ai.allTypes")} onChange={filter}
          options={[{ value: "", label: t("ai.allTypes") }, ...types.map(value => ({ value, label: value }))]} />
      </div>
      {parent && <p>{t("ai.tree")}</p>}
      <div className="ai-buttons">
        <button type="button" className="settings-btn" data-testid="ai-bulk" disabled={!matches.some(n => !selected.has(n.uid))}
          onClick={() => change(matches, true)}>{t("ai.select", { count: matches.length })}</button>
        <button type="button" className="settings-btn" disabled={!matches.some(n => selected.has(n.uid))}
          onClick={() => change(matches, false)}>{t("ai.remove")}</button>
      </div>
      <div className="sk-choices">
        {!matches.length && <p>{t("restricted.noMatch")}</p>}
        {matches.map(n => <label className="sk-option" key={n.uid}>
          <input type="checkbox" checked={selected.has(n.uid)} onChange={e => change([n], e.target.checked)} />
          <span>{n.name}{n.id !== n.name && <small>{n.id}</small>}</span><small>{n.type}</small>
        </label>)}
      </div>
    </section>
    {below?.(<label className="sk-consent"><input type="checkbox" checked={only} onChange={e => {
      search(""); branch(""); filter(""); setOnly(e.target.checked);
    }} />{t("ai.only")}</label>, () => { select(new Set()); setOnly(false); })}
  </>;
}

export function AiScope({ nodes, busy, review, submit, edit, authorize }: {
  nodes: ApiNode[]; busy: boolean; review?: ScopeReview;
  submit: (uids: string[], expires: number) => void; edit: () => void;
  authorize?: (body: object) => void;
}) {
  const { t, label, time } = useMcp();
  const [selected, select] = useState(new Set<string>());
  const [period, setPeriod] = useState("7");
  const [custom, setCustom] = useState("");
  const picked = nodes.filter(n => selected.has(n.uid));
  const missing = selected.size !== picked.length;
  const customTime = Date.parse(custom);
  const valid = period !== "custom" || (customTime > Date.now() && customTime <= Date.now() + 30 * day);
  const count = (n: number) => t("restricted.selected", { count: n });
  if (review) return <div className="sk-start" data-leave={authorize ? "draft" : undefined}>
    <div className="mc-stack">
      <section className="sk-block">
        <h3>{label("output")}</h3>
        <dl className="mc-counts" data-testid="ai-output">{statuses.map(s => <div key={s}>
          <dt>{t("status." + s)}</dt><dd className={"mc-" + s}>{review.summary[s]}</dd>
        </div>)}</dl>
        <p>{t("restricted.limited")}</p>
      </section>
      <p>{label("outside")}</p>
    </div>
    <section className="mc-stack">
      <h3>{count(review.labels.length)} · {label("limit")}</h3>
      <div className="ai-list">{review.labels.map(n => <p key={n.uid}>{n.name} · {n.id}</p>)}</div>
      <strong>{t("ai.until")} · {time(review.expires)}</strong>
      {authorize ? <Approval review={review} busy={busy} authorize={authorize} /> :
        <p>{review.labels.length === 1 && t("ai.single")} {review.overlap && t("ai.overlap")}</p>}
      <button className="settings-btn" disabled={busy} onClick={edit}>{t("restricted.back")}</button>
    </section>
  </div>;

  return <div className="sk-start" data-leave={selected.size ? "draft" : undefined}>
    <NodePicker nodes={nodes} selected={selected} select={select}>{(only, clear) =>
    <section className="sk-block">
      <div className="sk-top"><h3 aria-live="polite">{count(selected.size)}</h3>
        <button className="settings-btn" onClick={clear} disabled={!selected.size}>
          {t("ai.clear")}</button></div>
      {only}
      <p>{t("ai.snapshot")}</p>
      <div className="sk-field">{t("restricted.period")}
        <Dropdown value={period} onChange={setPeriod} ariaLabel={t("restricted.period")}
          options={[...[1,7,30].map(count => ({ value: String(count), label: t("restricted.days", { count }) })),
            { value: "custom", label: t("restricted.custom") }]} />
        {period === "custom" && <input type="datetime-local" className="settings-input" value={custom}
          aria-label={t("ai.until")} onChange={e => setCustom(e.target.value)} />}
        <p className={valid ? "" : "settings-err"}>{t("ai.limit")}</p>
      </div>
      {missing && <p role="alert">{t("ai.changed")}</p>}
      <button className="settings-btn settings-btn--primary" data-testid="ai-preview"
        disabled={busy || missing || !selected.size || !valid || selected.size > 10000}
        onClick={() => submit([...selected], period === "custom" ? customTime : Date.now() + Number(period) * day)}>
        {t("ai.preview")}</button>
    </section>}</NodePicker>
  </div>;
}

function Approval({ review, busy, authorize }: {
  review: ScopeReview; busy: boolean; authorize: (body: object) => void;
}) {
  const { t } = useMcp();
  const [checks, setChecks] = useState<Record<string, boolean>>({});
  const [password, setPassword] = useState("");
  const conditions = ["review", ...(review.labels.length === 1 ? ["single"] : []), ...(review.overlap ? ["overlap"] : [])];
  return <>
    {conditions.map(key => <label key={key} className="sk-consent">
      <input type="checkbox" checked={!!checks[key]} onChange={e => setChecks({ ...checks, [key]: e.target.checked })} />
      {t("ai." + key)}</label>)}
    <input type="password" className="settings-input" value={password} onChange={e => setPassword(e.target.value)}
      autoComplete="current-password" placeholder={t("ai.password")} aria-label={t("ai.password")} />
    <button className="settings-btn settings-btn--primary" disabled={busy || !password || !conditions.every(k => checks[k])}
      onClick={() => {
        authorize({ ...checks, password, proof: review.proof, confirm: true,
          uids: review.labels.map(n => n.uid), expires: review.expires });
        setPassword("");
      }}>{t("ai.approve")}</button>
  </>;
}
