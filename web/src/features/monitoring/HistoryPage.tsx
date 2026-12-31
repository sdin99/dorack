import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Dropdown } from "@/components/Dropdown";
import { ReadNotice } from "@/components/ReadNotice";
import { canonicalType } from "@/features/lab/node-detail-schema";
import { exportUrl, EXPORTS, fetchEvent, fetchHistory, findEvents } from "@/lib/data-source/api";
import { useDorack } from "@/lib/data-source/DorackData";
import { ABOUT, grainOf, type Conditions } from "../../../../api/src/usage/history";
import { EventDetail } from "./EventDetail";
import { marked, useEventText, withMeans } from "./event-text";
import { Finder, type Term } from "./Finder";
import { Head, markScrolled, useAddress, useHeights } from "./frame";
import { lanesFrom } from "./lane-rows";
import { Lanes } from "./Lanes";
import { FEW, groupsOf, METRICS, serversOf, type LabNode, type Metric, type Nodes } from "./live";
import { Drop, Note, Sign, useMedia, useWhen } from "./parts";
import { around, between, dayOf, DAY, firstDayOf, MINUTE, spanOf, stepsFor, type Asked } from "./range";
import { RangePicker } from "./RangePicker";
import { Sheet } from "./ServerPanel";

const FIRST = 14, MORE = 50, MOST = 1000;
const isMachine = (node: LabNode) => ["host", "vm"].includes(canonicalType(node.type) ?? "");
const NOBODY = "00000000-0000-0000-0000-000000000000";

/** The time, as long as somebody looks. */
function useNow(every: number) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = () => { if (document.visibilityState === "visible") setNow(Date.now()); }, timer = window.setInterval(tick, every);
    document.addEventListener("visibilitychange", tick);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
  }, [every]);
  return now;
}

export function HistoryPage({ onClose, onSettings, onTopology, onRunbook }: { onClose: () => void; onSettings?: () => void; onTopology: (id: string) => void; onRunbook: (id: string) => void }) {
  const { t, i18n } = useTranslation(), { NODES, inventoryRead } = useDorack(), address = useAddress(), refs = useHeights(), text = useEventText(), { clock } = useWhen();
  const beside = useMedia("(min-width: 1100px)"), narrow = useMedia("(max-width: 760px)"), now = useNow(MINUTE), first = firstDayOf(i18n.language);
  const eventId = address.get("event"), asked: Asked = { range: address.get("range"), from: address.get("from"), to: address.get("to") }, ranged = !!(asked.range || asked.from);
  const detail = useQuery({ queryKey: ["monitoring", "event", eventId], queryFn: () => fetchEvent(eventId), enabled: !!eventId, placeholderData: keepPreviousData, retry: 1,
    refetchInterval: ({ state: { data } }) => data && (data.to === null || data.to > Date.now() - 45 * MINUTE) ? 30_000 : false });
  // A link names only the event. The time around it follows from that.
  const latest = useRef(address), waiting = !!eventId && !ranged;
  latest.current = address;
  useEffect(() => {
    if (!waiting || detail.isPlaceholderData || detail.data === undefined && !detail.isError) return;
    latest.current.set({ range: undefined, from: undefined, to: undefined, ...(detail.data ? around(detail.data, Date.now()) : { range: "24h" }) });
  }, [waiting, detail.data, detail.isError, detail.isPlaceholderData]);

  const span = spanOf(asked, now, first), metric: Metric = METRICS.find(one => one === address.get("metric")) ?? "cpu", metrics: Record<Metric, string> = { cpu: "CPU", mem: t("usage.names.mem"), disk: t("usage.names.disk") };
  const terms = useMemo(() => ABOUT.flatMap(about => address.params.getAll(about).filter(Boolean).map((value): Term => [about, value])), [address.params]);
  // The field answers at once. The address follows, since browsers limit how often it may change.
  const [query, setQuery] = useState(address.get("q")), typed = address.get("q").trim(), wait = useRef(0);
  const ask = (value: string) => {
    setQuery(value);
    window.clearTimeout(wait.current);
    wait.current = window.setTimeout(() => latest.current.set({ q: value.trim(), event: undefined }), 350);
  };
  useEffect(() => () => window.clearTimeout(wait.current), []);
  const uidOf = (id: string) => NODES[id]?.uid as string ?? NOBODY;
  const chosen = useMemo(() => {
    const all: Conditions = {};
    for (const [about, value] of terms) (all[about] ??= []).push(about === "server" ? uidOf(value) : value);
    return withMeans(t, all);
  }, [terms, NODES, t]);
  const conditions = useMemo((): Conditions => !typed ? chosen : typed[0] === "#" ? typed.length > 1 ? { ...chosen, tag: [...(chosen.tag ?? []), typed.slice(1)] } : chosen : withMeans(t, { ...chosen, text: [...(chosen.text ?? []), typed] }), [chosen, typed, t]);
  const searching = Object.keys(conditions).length > 0, words = conditions.text ?? [];

  const [limit, setLimit] = useState(FIRST), what = JSON.stringify([conditions, asked]);
  useEffect(() => setLimit(FIRST), [what]);
  const change = (changes: Record<string, string | string[] | undefined>) => address.set({ event: undefined, ...changes });
  const take = (to: Asked) => change({ range: undefined, from: undefined, to: undefined, ...to });
  const setTerms = (next: Term[]) => { window.clearTimeout(wait.current); setQuery(""); change({ q: undefined, ...Object.fromEntries(ABOUT.map(about => [about, next.filter(([one]) => one === about).map(([, value]) => value)])) }); };

  const { servers } = useMemo(() => serversOf(NODES as Nodes, undefined, isMachine), [NODES]), ready = !waiting && !inventoryRead.pending;
  const serverOf = useMemo(() => {
    const has = new Set(servers.map(server => server.uid)), known = new Map(Object.values(NODES).map(node => [node.uid as string, node]));
    return (uid: string) => {
      const seen = new Set<string>();
      for (let at = known.get(uid); at && !seen.has(at.uid); at = NODES[at.parentId ?? ""]) { if (has.has(at.uid)) return at.uid as string; seen.add(at.uid); }
    };
  }, [NODES, servers]);
  const view = stepsFor(span, now, narrow ? 150 : 366), pace = view.every > 10 ? 10 * MINUTE : MINUTE, until = Math.ceil(span.to / pace) * pace;
  const history = useQuery({ queryKey: ["monitoring", "history", view.from, until, view.every, metric], queryFn: () => fetchHistory(view.from, until, view.every, metric), placeholderData: keepPreviousData, enabled: ready && servers.length > 0, retry: 1 });
  const found = useQuery({ queryKey: ["monitoring", "find", span.from, span.to, conditions, limit], queryFn: () => findEvents(span.from, span.to, conditions, Math.min(MOST, limit)), placeholderData: keepPreviousData, enabled: ready, retry: 1 });
  const { events = [], count = 0, beyond = 0 } = found.data ?? {};

  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const fold = useCallback((key: string) => setOpened(before => { const next = new Set(before); if (!next.delete(key)) next.add(key); return next; }), []);
  const lanes = useMemo(() => {
    const { server, tag } = conditions;
    // Asked for by name, or because something that fits happened there.
    const some = server || tag ? servers.filter(one => server?.includes(one.uid) || one.tags.some(own => tag?.includes(own)))
      : searching ? servers.filter(one => found.data?.servers.includes(one.uid) || words.some(word => one.name.toLowerCase().includes(word.toLowerCase()))) : servers;
    return some.length > FEW ? lanesFrom(groupsOf(some, servers, NODES as Nodes, "host"), opened) : some.map(one => ({ key: one.uid, name: one.name, server: one, uids: [one.uid], inside: !searching && one.depth > 0 }));
  }, [servers, conditions, searching, found.data?.servers, opened, NODES]);

  const here = eventId || (beside ? events[0]?.id : ""), standing = useQuery({ queryKey: ["monitoring", "event", here], queryFn: () => fetchEvent(here!), enabled: beside && !!here && !eventId, placeholderData: keepPreviousData, retry: 1 });
  const read = eventId ? detail : standing, event = here && (beside || !read.isPlaceholderData) ? read.data : undefined, current = events.find(one => one.id === here) ?? (event?.id === here ? event : undefined);
  const range: Record<string, string> = ranged ? {} : { range: span.name ?? "24h" };
  const select = (id: string) => { if (beside) address.set({ ...range, event: id }); else address.open("event", id, range); };
  const jump = (id: string) => address.set({ range: undefined, from: undefined, to: undefined, event: id });
  const look = (at: number, uids: string[], near: number) => {
    const close = events.filter(one => [one.uid, ...(one.facts.others ?? []).map(other => other.uid)].some(uid => uids.includes(serverOf(uid) ?? ""))).map(one => ({ one, away: Math.max(0, one.from - at, at - (one.to ?? now)) }))
      .filter(({ away }) => away <= near).sort((a, b) => a.away - b.away || (a.one.to ?? now) - a.one.from - ((b.one.to ?? now) - b.one.from))[0];
    if (close) select(close.one.id);
  };

  const days: [number, typeof events][] = [];
  for (const one of events) { const day = dayOf(one.from); if (days.at(-1)?.[0] !== day) days.push([day, []]); days.at(-1)![1].push(one); }
  const heading = (day: number) => {
    const ago = Math.round((dayOf(now) - day) / DAY), word = new Intl.RelativeTimeFormat(i18n.language, { numeric: "auto" }).format(-ago, "day");
    return ago < 2 ? word[0].toLocaleUpperCase(i18n.language) + word.slice(1) : new Date(day).toLocaleDateString(i18n.language, { month: "long", day: "numeric", weekday: "long", ...(new Date(day).getFullYear() !== new Date(now).getFullYear() && { year: "numeric" }) });
  };
  const oldest = found.data?.first, wider = () => take(oldest && oldest < now - 365 * DAY ? between(dayOf(oldest), now) : { range: "1y" });
  const more = <button type="button" className="mon-link" onClick={wider}>{t(oldest && oldest < now - 365 * DAY ? "monitoring.history.seeAll" : "monitoring.history.seeYear")}</button>;
  const grainName = (minutes: number) => minutes >= 60 ? new Intl.NumberFormat(i18n.language, { style: "unit", unit: "hour", unitDisplay: "long" }).format(minutes / 60) : new Intl.NumberFormat(i18n.language, { style: "unit", unit: "minute", unitDisplay: "long" }).format(minutes);
  const nothing = searching && found.isSuccess && !count && !lanes.length;
  const empty = !servers.length && !searching && found.isSuccess && !count && !beyond;
  const panel = read.isError && !event ? <Note alert>{t("monitoring.history.eventFailed")} <button type="button" className="mon-link" onClick={() => void read.refetch()}>{t("usage.retry")}</button></Note>
    : read.data === null ? <Note>{t("monitoring.history.gone")}</Note>
    : event ? <EventDetail key={event.id} event={event} onTopology={onTopology} onRunbook={onRunbook} onEvent={jump} /> : null;

  return <div className="mon hist" ref={refs.page} tabIndex={-1} data-testid="history" onScroll={markScrolled}>
    <Head tab="history" head={refs.head} onClose={onClose} onSettings={onSettings} />
    <div className="mon-bar" ref={refs.bar}>
      <Finder terms={terms} text={query} nodes={servers.map(server => server.node)} span={span} conditions={chosen} onText={ask} onTerms={setTerms} />
      <RangePicker span={span} now={now} first={first} conditions={conditions} onPick={take} />
      <Dropdown className="mon-metric" ariaLabel={t("monitoring.metric")} value={metric} onChange={value => address.set({ metric: value === "cpu" ? undefined : value })} options={METRICS.map(one => ({ value: one, label: metrics[one] }))} />
      {ready && <Drop name="file" label={t("monitoring.history.export")} text={!narrow} testId="history-export">{close => <><p>{t("monitoring.history.exportHint", { grain: grainName(grainOf(span.from, span.to, now, Infinity)) })}</p>
        {EXPORTS.map(one => <a key={one} className="mon-btn" download href={exportUrl(one, span.from, span.to, conditions, i18n.language)} data-testid={"export-" + one} onClick={close}>{t("monitoring.history.exports." + one)}</a>)}</>}</Drop>}
    </div>
    {inventoryRead.failed && !Object.keys(NODES).length ? <div className="mon-loading"><ReadNotice state={inventoryRead} source="inventory" /></div>
      : !ready || found.isPending ? <p className="mon-loading" role="status">{t("monitoring.history.loading")}</p>
      : found.isError && !found.data ? <div className="mon-loading"><Note alert>{t("usage.failed")} <button type="button" className="mon-link" onClick={() => { void found.refetch(); void history.refetch(); }}>{t("usage.retry")}</button></Note></div>
      : empty ? <main className="mon-empty"><h2>{t("monitoring.history.none")}</h2><p>{t("monitoring.history.noneHint")}</p></main>
      : nothing ? <main className="mon-empty hist-nothing"><h2>{t("monitoring.history.noMatch")}</h2>
        {beyond > 0 ? <><p>{t("monitoring.history.elsewhere", { count: beyond })}</p>{more}</> : <><p>{t("monitoring.history.tryLess")}</p><button type="button" className="mon-btn" onClick={() => setTerms([])}>{t("monitoring.clear")}</button></>}
        {eventId && <div className="hist-alone">{panel}</div>}</main>
      : <main className="hist-body">
        {lanes.length > 0 && (history.isError && !history.data ? <Note alert>{t("usage.failed")} <button type="button" className="mon-link" onClick={() => void history.refetch()}>{t("usage.retry")}</button></Note>
            : <Lanes lanes={lanes} data={history.data} view={view} name={metrics[metric]} serverOf={serverOf} event={current} narrow={narrow} live={span.live} onFold={fold} onLook={look} />)}
        <div className="hist-then" data-beside={beside || undefined}>
          <section className="hist-list" aria-label={t("monitoring.history.events")} aria-busy={found.isPlaceholderData} data-testid="found">
            <h3>{t(searching ? "monitoring.history.found" : "monitoring.history.events")}<span>{t("monitoring.history.count", { count })}</span></h3>
            {!events.length && <Note>{t("monitoring.history.quiet")}</Note>}
            {days.map(([day, some]) => <div key={day}><h4>{heading(day)}</h4>{some.map(one => {
              // A shutdown and a stopped agent already say why in their name.
              const told = ["stopped", "quit"].includes(one.kind) && !one.cause?.node, cause = one.cause && !told && text.cause(one.cause), note = text.note(one);
              return <button type="button" className="hist-item" key={one.id} data-id={one.id} aria-pressed={one.id === here && beside} onClick={() => select(one.id)}>
                <time>{clock(one.from)}</time><span><b>{marked(text.nameOf(one), words)}</b> {marked(text.what(one), words)}</span><em>{text.length(one)}</em>
                {(note || cause || one.label) && <small>{marked([note, cause && !note.includes(cause) && cause].filter(Boolean).join(" · "), words)}{one.label && <i data-label={one.label}>{t("monitoring.label." + one.label)}</i>}</small>}</button>;
            })}</div>)}
            {count > events.length && limit < MOST && <button type="button" className="mon-btn hist-older" disabled={found.isPlaceholderData} onClick={() => setLimit(limit + MORE)}>{t("monitoring.history.older", { count: count - events.length })}</button>}
            {searching && beyond > 0 && <p className="hist-beyond">{t("monitoring.history.beyond", { count: beyond })} {more}</p>}
          </section>
          {beside && here && <aside className="hist-detail" aria-busy={read.isPlaceholderData || read.isPending} aria-label={t("monitoring.history.detail")}>{panel}</aside>}
        </div>
      </main>}
    {!beside && eventId && !waiting && <Sheet wide key="event" label={t("monitoring.history.detail")} onClose={() => address.open("event")}>
      <button type="button" className="mon-link hist-back" onClick={() => address.open("event")}><Sign name="left" />{t("monitoring.tabs.history")}</button>{panel ?? <p className="mon-quiet" role="status">{t("monitoring.history.loading")}</p>}</Sheet>}
  </div>;
}
