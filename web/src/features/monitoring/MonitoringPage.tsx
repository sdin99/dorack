import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Dropdown } from "@/components/Dropdown";
import { GuideLink } from "@/components/GuideLink";
import { ReadNotice } from "@/components/ReadNotice";
import { canonicalType } from "@/features/lab/node-detail-schema";
import { useJobs } from "@/features/jobs/data";
import { JobList } from "@/features/jobs/Jobs";
import { fetchHour, fetchNow, type Job } from "@/lib/data-source/api";
import { useDorack } from "@/lib/data-source/DorackData";
import { Head, markScrolled, useAddress, useHeights, useTabs } from "./frame";
import { attentionOf, FEW, groupsOf, keepShape, keepViews, matches, METRICS, savedShape, savedViews, serversOf, termsOf, withJobs, type LabNode, type Metric, type Nodes, type Shape } from "./live";
import { AttentionList, CheckList, EventList, MachineList, Missing } from "./lists";
import { Note, Sign, useMedia, useWhen } from "./parts";
import { ServerPanel, Sheet } from "./ServerPanel";
import { ServerTable, type Order } from "./ServerTable";
import { Tiles } from "./Tiles";

const POLL = 5000;
const isMachine = (node: LabNode) => ["host", "vm"].includes(canonicalType(node.type) ?? "");

export function MonitoringPage({ onClose, onSettings, onTopology, onRunbook, onConnect, onJob }: {
  onClose: () => void; onSettings?: () => void; onTopology: (id: string) => void; onRunbook: (id: string) => void; onConnect?: (node: LabNode) => void; onJob: (job: Job) => void;
}) {
  const { t } = useTranslation(), { NODES, OUTAGES, inventoryRead } = useDorack(), { seconds } = useWhen(), address = useAddress(), refs = useHeights();
  const [paused, setPaused] = useState(false), go = useTabs(), beside = useMedia("(min-width: 1100px)");
  const now = useQuery({ queryKey: ["monitoring", "now"], queryFn: fetchNow, refetchInterval: paused ? false : POLL, refetchOnWindowFocus: !paused, retry: 1 });
  const { servers, without } = useMemo(() => serversOf(NODES as Nodes, now.data, isMachine), [NODES, now.data]);
  // It opens as it was left. A server more or less while it is open changes nothing.
  const first = useRef<Shape>(undefined);
  if (!first.current && servers.length) first.current = savedShape() ?? (servers.length > FEW ? "tiles" : "table");
  const shape = (["tiles", "table"] as const).find(one => one === address.get("view")) ?? first.current, table = shape === "table";
  const hour = useQuery({ queryKey: ["monitoring", "hour", table], queryFn: () => fetchHour(table), placeholderData: before => before, enabled: servers.length > 0, refetchInterval: paused ? false : 60_000, refetchOnWindowFocus: !paused });
  const attention = useMemo(() => attentionOf(servers, OUTAGES, hour.data?.high ?? [], NODES as Nodes), [servers, OUTAGES, hour.data, NODES]);
  const jobs = useJobs().data?.jobs, listed = useMemo(() => withJobs(attention, jobs ?? []), [attention, jobs]);

  const chosen = servers.find(server => server.id === address.get("server"));
  const select = (id?: string) => address.open("server", id === chosen?.id ? undefined : id);
  const close = () => {
    const back = refs.page.current?.querySelector<HTMLElement>(`[data-server="${CSS.escape(chosen!.id)}"]`);
    select();
    back?.focus({ preventScroll: true });
  };
  const pick = (id: string) => servers.some(server => server.id === id) ? address.open("server", id) : onTopology(id);
  const metric = METRICS.find(one => one === address.get("metric")) ?? "cpu", order: Order = METRICS.find(one => one === address.get("sort")) ?? "map";
  const names: Record<Metric, string> = { cpu: "CPU", mem: t("usage.names.mem"), disk: t("usage.names.disk") };

  // The field answers at once. The address follows, since browsers limit how often it may change.
  const [query, setQuery] = useState(address.get("q")), wait = useRef(0), latest = useRef(address);
  latest.current = address;
  const ask = (value: string, soon = false) => {
    setQuery(value);
    window.clearTimeout(wait.current);
    wait.current = window.setTimeout(() => latest.current.set({ q: value.trim() }), soon ? 0 : 400);
  };
  useEffect(() => () => window.clearTimeout(wait.current), []);
  const shown = useMemo(() => {
    const terms = termsOf(query, { [t("usage.names.mem")]: "mem", [t("usage.names.disk")]: "disk" });
    return terms.length ? servers.filter(server => matches(server, terms, id => NODES[id]?.name)) : servers;
  }, [servers, query, NODES, t]);
  const [views, setViews] = useState(savedViews), asked = query.trim();
  const keep = (next: string[]) => { setViews(next); keepViews(next); };

  const stale = now.isError && now.data, loading = inventoryRead.pending || (now.isPending && !now.isError);
  const status = paused ? t("monitoring.paused", { time: seconds(now.data?.at ?? Date.now()) }) : stale ? t("monitoring.stale", { time: seconds(now.data!.at) }) : t("monitoring.live");
  const panel = chosen && <ServerPanel key={chosen.uid} server={chosen} paused={paused} onClose={close} onTopology={onTopology} onRunbook={onRunbook} onHistory={() => go("history", { server: chosen.id })} />;
  const urgent = <AttentionList items={asked ? listed.filter(item => shown.some(server => server.id === item.nodeId)) : listed} servers={servers} onPick={pick} onJob={onJob} />;
  const events = <EventList paused={paused} onEvent={event => go("history", { event })} onAll={() => go("history")} />, by = address.get("by") === "tag" ? "tag" : "host";
  const shapeTo = (next: Shape) => { keepShape(next); address.set({ view: next }); }, sort = (value: string) => address.set({ sort: value === "map" ? undefined : value });
  // They stay in sight where there is room for that.
  const tools = <div className="mon-tools">
    <div className="mon-seg" role="group" aria-label={t("monitoring.shape")}>
      <button type="button" aria-pressed={!table} onClick={() => shapeTo("tiles")}>{t("monitoring.tiles")}</button>
      <button type="button" aria-pressed={table} onClick={() => shapeTo("table")}>{t("monitoring.table")}</button></div>
    {table ? <Dropdown className="mon-order" testId="monitoring-order" ariaLabel={t("monitoring.order")} value={order} onChange={sort}
      options={[{ value: "map", label: t("monitoring.orderMap") }, ...METRICS.map(one => ({ value: one, label: t("monitoring.orderBy", { name: names[one] }) }))]} />
      : <><Dropdown className="mon-by" ariaLabel={t("monitoring.group")} value={by} onChange={value => address.set({ by: value === "host" ? undefined : value })}
        options={[{ value: "host", label: t("monitoring.byHost") }, { value: "tag", label: t("monitoring.byTag") }]} />
        <Dropdown className="mon-metric" ariaLabel={t("monitoring.metric")} value={metric} onChange={value => address.set({ metric: value === "cpu" ? undefined : value })}
          options={METRICS.map(one => ({ value: one, label: names[one] }))} /></>}
  </div>;

  const closing = useRef<(() => void) | undefined>(undefined);
  closing.current = beside && chosen ? close : undefined;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !e.isComposing && !document.querySelector('dialog[open], [role="dialog"], [role="listbox"]')) closing.current?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return <div className="mon" ref={refs.page} tabIndex={-1} data-testid="monitoring"
    onScroll={markScrolled}>
    <Head tab="live" head={refs.head} onClose={onClose} onSettings={onSettings} />
    {servers.length > 0 && <div className="mon-bar" ref={refs.bar}>
      <h2>{t("monitoring.servers", { count: servers.length })}</h2>
      <span className="mon-status" role="status" data-state={stale ? "stale" : paused ? "paused" : "live"}><i aria-hidden="true" />{status}</span>
      <button type="button" className="mon-btn mon-hold" aria-pressed={paused} onClick={() => { if (paused) void now.refetch(); setPaused(!paused); }}>
        <Sign name={paused ? "play" : "pause"} /><span>{t(paused ? "monitoring.resume" : "monitoring.pause")}</span></button>
      <label className="mon-find"><Sign name="look" /><input type="search" value={query} placeholder={t("monitoring.findHint")} aria-label={t("monitoring.find")} spellCheck={false} autoCapitalize="none" enterKeyHint="search"
        onChange={e => ask(e.target.value)} onKeyDown={e => { if (e.key === "Escape" && query) { e.preventDefault(); ask("", true); } }} /></label>
      {beside && tools}
    </div>}
    {loading ? <p className="mon-loading" role="status">{t("monitoring.loading")}</p>
      : inventoryRead.failed && !Object.keys(NODES).length ? <div className="mon-loading"><ReadNotice state={inventoryRead} source="inventory" /></div>
      : now.isError && !now.data ? <div className="mon-loading"><Note alert>{t("monitoring.failed")} <button type="button" className="mon-link" onClick={() => void now.refetch()}>{t("usage.retry")}</button></Note></div>
      : !servers.length ? <main className="mon-empty">
        {listed.length > 0 && urgent}
        <h2>{t("monitoring.none")}</h2><p>{t(without.length ? "monitoring.noneHint" : "monitoring.noneAtAll")} <GuideLink page="monitoring/" /></p>
        {without.length > 0 ? <section><h3>{t("monitoring.known", { count: without.length })}</h3><MachineList nodes={without} onConnect={onConnect} /></section>
          : <button type="button" className="mon-btn" onClick={onClose}><Sign name="back" />{t("monitoring.back")}</button>}
        <CheckList onPick={onTopology} /><JobList onPick={onJob} />
      </main> : <main className="mon-body" data-panel={beside || undefined}>
        <div className="mon-main">
          {now.data?.enabled === false && <Note alert>{t("monitoring.off")}</Note>}
          {(views.length > 0 || asked) && <nav className="mon-views" aria-label={t("monitoring.views")}>
            {views.length > 0 && <button type="button" aria-pressed={!asked} onClick={() => ask("", true)}>{t("monitoring.viewAll")}</button>}
            {views.map(view => <span key={view}><button type="button" aria-pressed={asked === view} onClick={() => ask(view, true)}>{view}</button>
              <button type="button" aria-label={t("monitoring.viewRemove", { name: view })} title={t("monitoring.viewRemove", { name: view })} onClick={() => keep(views.filter(one => one !== view))}><Sign name="close" /></button></span>)}
            {asked && !views.includes(asked) && <button type="button" className="mon-link" onClick={() => keep([...views, asked])}>{t("monitoring.viewSave")}</button>}
          </nav>}
          {!beside && urgent}
          <section className="mon-all" aria-label={t("monitoring.all")}>
            {(asked || !beside || !table) && <header>
              {(asked || !beside) && <h3>{t(asked ? "monitoring.found" : "monitoring.all")}<span>{shown.length}</span></h3>}
              {!table && <p className="mon-scale" aria-hidden="true"><span>{names[metric]} 0% <i className="mon-scale-heat" /> 100%</span><span><i className="mon-scale-gone" />{t("monitoring.what.lost")}</span><span><i className="mon-scale-look" />{t("monitoring.attention")}</span></p>}
              {!beside && tools}
            </header>}
            {!shown.length ? <Note>{t("monitoring.noMatch")} <button type="button" className="mon-link" onClick={() => ask("", true)}>{t("monitoring.clear")}</button></Note>
              : table ? <ServerTable servers={shown} order={order} onOrder={sort} lines={hour.data?.servers ?? {}} nested={!asked} selected={chosen?.id} onSelect={select} />
              : <Tiles groups={groupsOf(shown, servers, NODES as Nodes, by)} by={by} metric={metric} attention={attention} selected={chosen?.id} onSelect={select} />}
          </section>
          {!asked && <><Missing nodes={without} onConnect={onConnect} /><CheckList onPick={onTopology} /><JobList onPick={onJob} />{!beside && events}</>}
        </div>
        {beside && <aside className="mon-side" aria-label={chosen?.name ?? t("monitoring.attention")}><div className="mon-panel">{panel || <>{urgent}{events}</>}</div></aside>}
      </main>}
    {!beside && chosen && <Sheet key={chosen.uid} label={chosen.name} onClose={close}>{panel}</Sheet>}
  </div>;
}
