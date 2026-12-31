import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Dropdown } from "@/components/Dropdown";
import { NodeIcon } from "@/components/icons/NodeIcon";
import { useAuth } from "@/lib/auth/AuthProvider";
import { useDorack } from "@/lib/data-source/DorackData";
import { categories, statuses, CategoryIcon, hasStatus, Glyph } from "./RunbookControls";

export function relativeTime(iso: string, locale: string) {
  const seconds = (Date.parse(iso) - Date.now()) / 1000;
  if (!Number.isFinite(seconds)) return "—";
  if (Math.abs(seconds) > 604800) return new Date(iso).toLocaleDateString(locale);
  const fmt = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  for (const [unit, size] of [["day", 86400], ["hour", 3600], ["minute", 60]] as const) {
    if (Math.abs(seconds) >= size) return fmt.format(Math.trunc(seconds / size), unit);
  }
  return fmt.format(0, "second");
}

type Facet = "category" | "status" | "nodes" | "tags";
const initial: Record<Facet, string[]> = { category: [], status: [], nodes: [], tags: [] };

export function RunbookList({ id, hidden, recent, onOpen, onCreate, nodeLabel }: {
  id: string | null; hidden: boolean; recent: string[];
  onOpen: (id: string) => void; onCreate: () => void; nodeLabel: (id: string) => string;
}) {
  const { RUNBOOKS, NODES, runbookLoading, runbookError, retryRunbooks } = useDorack();
  const { t, i18n } = useTranslation();
  const { canEdit } = useAuth();
  const ui = (key: string) => t("runbook.ui." + key);
  const [q, setQ] = useState("");
  const [filters, setFilters] = useState(initial);
  const [expanded, setExpanded] = useState(false);
  const [sort, setSort] = useState("time");
  const [viewed, setViewed] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const positions = useRef({ table: 0, sidebar: 0 });
  const layout = id ? "sidebar" : "table";
  const all = Object.values(RUNBOOKS);
  const needle = q.trim().toLocaleLowerCase();
  const rows = all.filter(r =>
    (!viewed || recent.includes(r.id)) &&
    (!filters.category.length || filters.category.includes(r.category)) &&
    (!filters.status.length || (hasStatus(r.category) && filters.status.includes(r.status))) &&
    (!filters.nodes.length || r.nodeRefs.some(n => filters.nodes.includes(n))) &&
    filters.tags.every(tag => r.tags.includes(tag)) &&
    (!needle || [r.title, r.summary, ...r.tags, ...r.nodeRefs, ...r.nodeRefs.map(nodeLabel)]
      .some(value => value?.toLocaleLowerCase().includes(needle)))
  ).sort((a, b) => sort === "alpha" ? a.title.localeCompare(b.title, i18n.language)
    : sort === "viewed" ? recent.indexOf(a.id) - recent.indexOf(b.id)
    : Date.parse(b.updatedAt) - Date.parse(a.updatedAt));

  useLayoutEffect(() => {
    if (hidden || !body.current) return;
    body.current.scrollTop = positions.current[layout];
    if (id) body.current.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ block: "nearest" });
  }, [id, layout, hidden]);
  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey ||
          document.querySelector("dialog[open]") || !input.current?.offsetWidth ||
          (event.target as HTMLElement)?.closest("input, textarea, [contenteditable]")) return;
      event.preventDefault();
      input.current.focus();
    };
    window.addEventListener("keydown", focusSearch);
    return () => window.removeEventListener("keydown", focusSearch);
  }, []);

  const reset = () => { setQ(""); setFilters(initial); };
  useLayoutEffect(() => {
    positions.current = { table: 0, sidebar: 0 };
    body.current?.scrollTo(0, 0);
  }, [q, filters, viewed, sort]);
  const change = (key: Facet, value: string) => {
    const values = filters[key];
    setFilters({ ...filters, [key]: values.includes(value) ? values.filter(v => v !== value) : [...values, value] });
  };
  const facets = [
    ["category", "type", categories, (v: string) => t("runbook.category." + v)],
    ["status", "state", statuses, (v: string) => t("runbook.state." + v)],
    ["nodes", "node", [...new Set(all.flatMap(r => r.nodeRefs))], nodeLabel],
    ["tags", "tags", [...new Set(all.flatMap(r => r.tags))].sort(), (v: string) => v],
  ] as const;
  const count = Object.values(filters).flat().length;
  const first = rows.find(r => r.id === recent[0]) ?? rows[0];
  const sortMenu = <Dropdown ariaLabel={ui("sort")} className="rw-sort" value={sort} onChange={setSort}
    options={(viewed ? ["viewed", "time", "alpha"] : ["time", "alpha"]).map(value => ({ value, label: ui(value) }))} />;
  const create = canEdit && <button className="rw-btn rw-primary" data-testid="runbook-new" onClick={onCreate}><Glyph name="plus" />{ui("new")}</button>;
  const failure = !all.length && runbookError;
  return <section aria-label={ui("library")} hidden={hidden}
    className={"rb-list-wrap rw-" + layout + (id ? " rb-list-wrap--hidden-on-mobile" : "")}>
    <div className="rw-heading">
      <h1>{t("runbook.title")} {!failure && !runbookLoading && <small>{all.length}</small>}</h1>
      {!failure && !runbookLoading && create}
    </div>
    {!!all.length && <>
      <div className="rw-tabs">
        {[false, true].map(tab => <button key={String(tab)} aria-pressed={viewed === tab}
          onClick={() => { setViewed(tab); setSort(tab ? "viewed" : "time"); }}>
          {ui(tab ? "recent" : id ? "shortAll" : "all")}</button>)}
        {id ? sortMenu : <button className="rw-btn" disabled={!first} onClick={() => onOpen(first.id)}>
          <Glyph name="panels" />{ui("together")}</button>}
      </div>
      <div className="rw-tools">
        <label className="rw-search"><Glyph name="search" />
          <input type="search" ref={input} value={q} aria-label={ui("search")} data-testid="runbook-search"
            placeholder={ui(id ? "shortSearch" : "search")} onChange={e => setQ(e.target.value)} />
          {!q && <kbd>/</kbd>}
        </label>
        <button className="rw-btn rw-filter" aria-label={ui("filter")} aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}><Glyph name="tune" />{count || null}</button>
        <div className={"rw-facets" + (expanded ? " open" : "")}>
          {facets.map(([key, label, values, name]) => values.length > 0 &&
            <Dropdown key={key} ariaLabel={ui(label)} testId={"runbook-filter-" + key} value="" placeholder={ui(label)}
              options={values.map(value => ({ value, label: (filters[key].includes(value) ? "✓ " : "") + name(value) }))}
              onChange={value => change(key, value)} />)}
        </div>
        {!id && sortMenu}
      </div>
      {count > 0 && <div className="rw-active">
        {facets.map(([key, , , name]) => filters[key].map(v =>
          <button className="rw-chip" key={key + v} onClick={() => change(key, v)}>{name(v)} ×</button>))}
        <button onClick={reset}>{ui("reset")}</button>
      </div>}
      {!id && <div className="rw-row rw-columns">{["title", "type", "nodes", "state", "updated"].map(k => <span key={k}>{ui(k)}</span>)}</div>}
    </>}
    <div ref={body} className="rb-list-body" onScroll={e => { positions.current[layout] = e.currentTarget.scrollTop; }}
      onKeyDown={e => {
        const row = (e.target as HTMLElement).closest("button.rw-row");
        const next = e.key === "ArrowDown" ? row?.nextElementSibling : e.key === "ArrowUp" ? row?.previousElementSibling : null;
        if (next instanceof HTMLButtonElement) { e.preventDefault(); next.focus(); }
      }}>
      {rows.map(r => {
        const node = r.nodeRefs[0];
        const extra = r.nodeRefs.length - 1;
        return <button className="rw-row" key={r.id} data-testid={"runbook-item-" + r.id}
          aria-current={id === r.id ? "page" : undefined} onClick={() => onOpen(r.id)}>
          <strong className={"rw-name cat-" + r.category}><CategoryIcon cat={r.category} /><span>{r.title}</span>
            {r.meta?.severity && <small data-severity={r.meta.severity}>{r.meta.severity}</small>}
          </strong>
          <span className={"rw-category cat-" + r.category}>{t("runbook.category." + r.category)}</span>
          <span className="rw-node" title={r.nodeRefs.map(nodeLabel).join(", ")}>
            {!id && NODES[node] && <NodeIcon node={NODES[node]} size={17} />}
            <span>{node ? nodeLabel(node) : ui("none")}</span>
            {extra > 0 && <small>+{extra}</small>}
          </span>
          <span className={hasStatus(r.category) ? "rw-" + r.status : ""}>{hasStatus(r.category) ? t("runbook.state." + r.status) : "—"}</span>
          <time dateTime={r.updatedAt} title={new Date(r.updatedAt).toLocaleString(i18n.language)}>{relativeTime(r.updatedAt, i18n.language)}</time>
        </button>;
      })}
      {!rows.length && <div className="rw-empty">
        {runbookLoading ? ui("loading") : failure ? <><p role="alert">{ui("loadError")}</p><button className="rw-btn" onClick={retryRunbooks}>{ui("retry")}</button></>
          : !all.length ? <div data-testid="runbooks-empty"><h2>{ui("empty")}</h2>{canEdit && <p>{ui("start")}</p>}</div>
          : needle || count ? <><p>{ui("nothing")}</p><button className="rw-btn" onClick={reset}>{ui("reset")}</button></> : ui("unread")}
      </div>}
    </div>
    {id ? <button className="rw-table-link" onClick={() => onOpen("")}><Glyph name="panels" />{ui("table")}<Glyph name="next" /></button>
      : !!all.length && <footer><span>{t("runbook.ui.count", { n: rows.length })}</span><span>{ui("noStatus")}</span></footer>}
  </section>;
}
