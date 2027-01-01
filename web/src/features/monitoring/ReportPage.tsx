import { useEffect, useState, type ReactNode } from "react";
import { gap } from "@/i18n/units";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Link, useLocation } from "react-router-dom";
import { Dropdown } from "@/components/Dropdown";
import { Modal } from "@/features/lab/RunbookControls";
import { useAuth } from "@/lib/auth/AuthProvider";
import { deleteReport, fetchReport, fetchReports, saveReportSettings, type ReportList, type SavedReport } from "@/lib/data-source/api";
import { useDorack } from "@/lib/data-source/DorackData";
import { DismissOnBack } from "@/lib/DismissOnBack";
import { langOf } from "../../../../api/src/lib/languages";
import { duration } from "../../../../api/src/notify/message";
import { textsOf } from "../../../../api/src/notify/words";
import { dayAt, dueAt, periodOf, REPORTS, SHOWN, type Change, type Level, type ReportKind, type ReportServer } from "../../../../api/src/usage/report-rules";
import { enough, eventName, eventNote, gapsText, moment, percent, periodName, signed, told, type About } from "../../../../api/src/usage/report-text";
import { Head, markScrolled, useAddress, useHeights, useTabs } from "./frame";
import { MailDialog, type Sent } from "./MailDialog";
import { Drop, Note, Sign } from "./parts";
import { DAY, written } from "./range";
import { RecordDialog } from "./RecordDialog";
import { graphOf, Weeks } from "./report-graphs";
import { reportRecord } from "./report-record";
import "./report.css";

const SHELF: Record<ReportKind, number> = { week: 4, month: 3 }, SERVERS = 20, EVENTS = 10, HIGH = 85, BIG = 10;
const key = ["monitoring", "reports"], myZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

export function ReportPage({ onClose, onSettings, onNotifications, onRunbook }: { onClose: () => void; onSettings?: () => void; onNotifications?: () => void; onRunbook: (id: string) => void }) {
  const { t, i18n } = useTranslation(), lang = langOf(i18n.language), address = useAddress(), refs = useHeights(), client = useQueryClient(), { state } = useLocation();
  const list = useQuery({ queryKey: key, queryFn: fetchReports, refetchInterval: ({ state: { data } }) => data?.making ? 2_000 : 5 * 60_000, retry: 1 });
  // Where the days begin is not known before somebody opens the page or asks for mails.
  const zone = useMutation({ mutationFn: saveReportSettings, onSettled: () => client.invalidateQueries({ queryKey: key }) }), { isAdmin } = useAuth(), unset = isAdmin && list.data?.enabled && list.data.zone === null;
  useEffect(() => { if (unset && zone.isIdle) zone.mutate({ zone: myZone() }); }, [unset, zone]);

  const { reports = [], making } = list.data ?? {}, asked = address.get("report"), chosen = reports.find(one => one.id === asked) ?? (asked ? undefined : reports.find(one => one.kind === "week") ?? reports[0]);
  const report = useQuery({ queryKey: ["monitoring", "report", chosen?.id], queryFn: () => fetchReport(chosen!.id), enabled: !!chosen, staleTime: 60_000, retry: 1 });
  const name = (one: { kind: ReportKind; day: string }) => periodName({ ...one, lang }), count = (n: number) => n ? t("monitoring.report.count", { count: n }) : "";
  const [all, setAll] = useState<ReportKind | null>(null);
  useEffect(() => { refs.page.current?.scrollTo(0, 0); }, [chosen?.id]);

  const wait = making || unset ? t("monitoring.report.making") : null;
  return <div className="mon rep" ref={refs.page} tabIndex={-1} data-testid="reports" onScroll={markScrolled}>
    <Head tab="report" head={refs.head} onClose={onClose} onSettings={onSettings} />
    {!list.data ? <p className="mon-loading" role={list.isError ? "alert" : "status"}>{list.isError ? <>{t("monitoring.report.failed")} <button type="button" className="mon-link" onClick={() => void list.refetch()}>{t("usage.retry")}</button></> : t("monitoring.report.loading")}</p>
      : !reports.length ? <main className="mon-empty" data-testid="no-report"><h2>{wait ?? t("monitoring.report.none")}</h2>{!wait && <Why list={list.data} lang={lang} onSettings={onSettings} />}</main>
      : <div className="rep-body">
        <nav className="rep-shelf" aria-label={t("monitoring.report.list")}>
          {REPORTS.map(kind => { const some = reports.filter(one => one.kind === kind), most = all === kind ? some.length : SHELF[kind]; return some.length > 0 && <section key={kind}><h3>{t("monitoring.report." + kind)}</h3>
            {some.filter((one, i) => i < most || one === chosen).map(one => <Link key={one.id} to={{ search: "?report=" + one.id }} replace state={state} aria-current={one === chosen ? "page" : undefined}>{name(one)}<small>{count(one.count)}</small></Link>)}
            {some.length > SHELF[kind] && <button type="button" aria-expanded={all === kind} onClick={() => setAll(all === kind ? null : kind)}>{t(all === kind ? "monitoring.report.fewer" : "monitoring.report.older")}</button>}</section>; })}
          {!list.data.on && <p>{t("monitoring.report.off")}</p>}
        </nav>
        <div className="rep-pick"><Dropdown ariaLabel={t("monitoring.report.list")} testId="report-pick" value={chosen?.id ?? ""} placeholder={t("monitoring.report.list")} onChange={id => address.set({ report: id })}
          options={reports.map(one => ({ value: one.id, label: name(one), description: [t("monitoring.report." + one.kind), count(one.count)].filter(Boolean).join(" · ") }))} /></div>
        {!chosen || report.data === null ? <main className="rep-page"><Note>{t("monitoring.report.gone")}</Note></main>
          : report.data ? <ReportView key={report.data.id} report={report.data} onRunbook={onRunbook} onNotifications={onNotifications} onGone={() => { address.set({ report: undefined }); void client.invalidateQueries({ queryKey: key }); }} />
          : <main className="rep-page" aria-busy={report.isPending}>{report.isError ? <Note alert>{t("monitoring.report.failed")} <button type="button" className="mon-link" onClick={() => void report.refetch()}>{t("usage.retry")}</button></Note> : <p className="mon-quiet" role="status">{t("monitoring.report.loading")}</p>}</main>}
      </div>}
  </div>;
}

/** Why there is none yet, and when there will be one. */
function Why({ list: { on, enabled, hour, zone }, lang, onSettings }: { list: ReportList; lang: About["lang"]; onSettings?: () => void }) {
  const { t } = useTranslation();
  if (!enabled) return <p>{t("monitoring.report.disabled")}</p>;
  if (!on) return <><p>{t("monitoring.report.off")}</p>{onSettings && <button type="button" className="mon-btn" onClick={onSettings}>{t("monitoring.toSettings")}</button>}</>;
  const place = zone ?? myZone(), now = Date.now(), days = [now - 7 * DAY, now].map(at => dueAt(periodOf("week", dayAt(at, place), place), hour, place));
  return <p>{t("monitoring.report.first", { date: moment(days.find(at => at > now) ?? days[1], { lang, zone: place }) })}</p>;
}

function ReportView({ report: { id, kind, day, zone, madeAt, content }, onRunbook, onNotifications, onGone }: { report: SavedReport; onRunbook: (id: string) => void; onNotifications?: () => void; onGone: () => void }) {
  const { t, i18n } = useTranslation(), { canEdit, isAdmin } = useAuth(), { NODES } = useDorack(), tabs = useTabs(), lang = langOf(i18n.language), words = textsOf(lang).report, about: About = { kind, day, zone, lang }, { servers, changes, events, eventCount } = content;
  const [allChanges, setAllChanges] = useState(false), [allServers, setAllServers] = useState(false), [allEvents, setAllEvents] = useState(false), [writing, setWriting] = useState(false), [saved, setSaved] = useState(""), [asking, setAsking] = useState(false), [mailing, setMailing] = useState(false), [sent, setSent] = useState<Sent | null>(null);
  const name = periodName(about), { from, to } = periodOf(kind, day, zone), title = `${words.names[kind]} ${name}`, gaps = gapsText(content, lang);
  const idOf = (uid: string) => Object.values(NODES).find(node => node.uid === uid)?.id as string | undefined;
  const remove = useMutation({ mutationFn: () => deleteReport(id), onSuccess: onGone });
  usePrinted(title);

  /** Where the hours of it are, as long as the server is there. */
  function link(change: Change) {
    if (change.what === "event") return <button type="button" className="mon-link" onClick={() => tabs("history", { event: change.id })}>{t("monitoring.report.toEvent")}</button>;
    const server = idOf(change.uid), of = change.what === "usage" || change.what === "total" ? change.of : "disk", since = change.what === "usage" ? from : Math.min(from, to - 30 * DAY);
    return server && <button type="button" className="mon-link" onClick={() => tabs("history", { server, ...(of !== "cpu" && { metric: of }), from: written(since), to: written(to) })}>{t("monitoring.report.toUsage." + of)}</button>;
  }
  const acts = <>
    {isAdmin && <button type="button" className="mon-btn" onClick={() => { setSent(null); setMailing(true); }} data-testid="report-mail"><Sign name="mail" />{t("monitoring.report.mail.open")}</button>}
    {canEdit && <button type="button" className="mon-btn" onClick={() => setWriting(true)} data-testid="report-runbook"><Sign name="book" />{t("monitoring.record.save")}</button>}
    <button type="button" className="mon-btn" onClick={() => window.print()} data-testid="report-print"><Sign name="print" />{t("monitoring.report.print")}</button>
  </>;
  return <main className="rep-page" data-testid="report">
    <header><div><h2>{name}</h2><p>{[words.names[kind], words.servers(servers.length), words.made(moment(madeAt, about))].join(" · ")}</p></div>
      {/* Beside each other where there is room, in a menu where there is not. */}
      <div className="rep-acts">{!canEdit ? acts : <><div className="rep-wide">{acts}</div><div className={isAdmin ? undefined : "rep-narrow"}><Drop name="more" label={t("monitoring.report.more")} testId="report-more">{close => <><div className="rep-narrow" onClick={close}>{acts}</div>{isAdmin && <button type="button" className="mon-btn" data-danger data-testid="report-delete" onClick={() => { close(); setAsking(true); }}><Sign name="trash" />{t("monitoring.report.delete")}</button>}</>}</Drop></div></>}</div></header>
    {saved && <p className="hist-saved" role="status">{t("monitoring.record.saved")} <button type="button" className="mon-link" onClick={() => onRunbook(saved)}>{t("monitoring.record.read")}</button></p>}
    {sent && <p className="hist-saved" role="status">{t("monitoring.report.mail.sent", { name: sent.name })}{sent.refused && <> {t("notify.mail.refused", { list: sent.refused.join(", ") })}</>}</p>}

    <section data-testid="report-changes"><h3>{words.changes}{changes.length > 0 && <span>{t("monitoring.report.count", { count: changes.length })}</span>}</h3>
      {!changes.length && <p className="rep-none">{words.nothing}</p>}
      {changes.map((change, i) => {
        const { title, lines, cause } = told(change, content, about), event = change.what === "event" ? events.find(one => one.id === change.id) : undefined, graph = graphOf(change, about, to, event);
        return <article key={i} className="rep-new" data-rest={i >= SHOWN && !allChanges || undefined} data-what={change.what}><div>
          <h4>{title}{event?.label && <i data-label={event.label}>{words[event.label]}</i>}</h4>{lines.length > 0 && <p>{lines.join(gap(lang))}</p>}
          {cause && <p>{words.cause}: {cause.text} <i>{cause.sure ? words.sure : words.likely}</i></p>}{link(change)}</div>{graph}</article>;
      })}
      {changes.length > SHOWN && <Rest open={allChanges} onOpen={() => setAllChanges(!allChanges)}>{t("monitoring.report.moreChanges", { count: changes.length - SHOWN })}</Rest>}</section>

    {servers.length > 0 && <section data-testid="report-servers"><h3>{words.usage}</h3><div className="rep-scroll"><Table servers={servers} kind={kind} all={allServers} lang={lang} /></div>
      {servers.length > SERVERS && <Rest open={allServers} onOpen={() => setAllServers(!allServers)}>{t("monitoring.report.moreServers", { count: servers.length - SERVERS })}</Rest>}</section>}

    {events.length > 0 && <section data-testid="report-events"><h3>{words.events}<span>{t("monitoring.history.count", { count: eventCount })}</span></h3><ul>
      {events.map((event, i) => { const note = eventNote(event, lang, to); return <li key={event.id} data-rest={i >= EVENTS && !allEvents || undefined}><time dateTime={new Date(event.from).toISOString()}>{moment(event.from, about)}</time>
        <button type="button" onClick={() => tabs("history", { event: event.id })}><b>{event.name}</b> {eventName(event, lang)}</button>{event.label && <i data-label={event.label}>{words[event.label]}</i>}{note && <p>{note}</p>}</li>; })}</ul>
      {events.length > EVENTS && <Rest open={allEvents} onOpen={() => setAllEvents(!allEvents)}>{t("monitoring.report.moreEvents", { count: events.length - EVENTS })}</Rest>}
      {eventCount > events.length && <p className="rep-foot">{t("monitoring.report.beyond", { count: eventCount - events.length })} <button type="button" className="mon-link" onClick={() => tabs("history", { from: written(from), to: written(to) })}>{t("monitoring.report.inHistory")}</button></p>}</section>}
    {gaps.length > 0 && <p className="rep-foot">{gaps.join(gap(lang))}</p>}

    {mailing && onNotifications && <MailDialog report={id} onSettings={onNotifications} onClose={() => setMailing(false)} onSent={sent => { setMailing(false); setSent(sent); }} />}
    {writing && <RecordDialog heading={t("monitoring.record.save")} category="task" meta={{ report: id }} onClose={() => setWriting(false)} onSaved={book => { setWriting(false); setSaved(book); }}
      start={() => reportRecord(content, about, { idOf, away: ms => duration(ms, lang), next: t("monitoring.record.next") })} />}
    {asking && <div className="rw"><DismissOnBack dismiss={() => { if (!remove.isPending) setAsking(false); }} /><Modal title={t("monitoring.report.ask", { name })} onCancel={() => { if (!remove.isPending) setAsking(false); }}>
      <p>{t("monitoring.report.askHint")}</p>{remove.isError && <p className="rw-error" role="alert">{t("monitoring.report.deleteFailed")}</p>}
      <footer><button type="button" className="rw-btn" data-first disabled={remove.isPending} onClick={() => setAsking(false)}>{t("runbook.ui.cancel")}</button>
        <button type="button" className="rw-btn rw-danger" data-testid="report-delete-yes" disabled={remove.isPending} onClick={() => remove.mutate()}>{t("monitoring.report.delete")}</button></footer></Modal></div>}
  </main>;
}

const Rest = ({ open, onOpen, children }: { open: boolean; onOpen: () => void; children: ReactNode }) => {
  const { t } = useTranslation();
  return <button type="button" className="mon-btn rep-rest" aria-expanded={open} onClick={onOpen}>{open ? t("monitoring.report.fewer") : children}</button>;
};

/** On paper it is light, whatever the screen is, and a file of it has the name of the report. */
function usePrinted(title: string) {
  useEffect(() => {
    const root = document.documentElement, was = { title: "", theme: "" };
    const start = () => { was.title = document.title; was.theme = root.dataset.theme ?? ""; document.title = title; root.dataset.theme = "light"; };
    const end = () => { document.title = was.title; if (was.theme) root.dataset.theme = was.theme; else delete root.dataset.theme; };
    window.addEventListener("beforeprint", start);
    window.addEventListener("afterprint", end);
    return () => { window.removeEventListener("beforeprint", start); window.removeEventListener("afterprint", end); };
  }, [title]);
}

function Table({ servers, kind, all, lang }: { servers: ReportServer[]; kind: ReportKind; all: boolean; lang: About["lang"] }) {
  const { t } = useTranslation(), say = (name: string) => t("monitoring.report.table." + name), words = textsOf(lang).report, week = kind === "week", span = week ? 3 : 2;
  const cells = (one: ReportServer, of: "cpu" | "mem") => {
    const level: Level | null = one[of], up = Math.abs(level?.by ?? 0) >= BIG, thin = !enough(one);
    return week ? <><td data-up={up || undefined} data-thin={thin || undefined}>{level ? percent(level.mean) : "–"}</td><td className="rep-more-cell">{level ? percent(level.max) : "–"}</td><td className="rep-more-cell" data-up={up || undefined}>{signed(level?.by ?? null)}</td></>
      : <><td className="rep-more-cell">{level?.parts && <Weeks values={level.parts} up={up} />}</td><td data-up={up || undefined} data-thin={thin || undefined}>{level ? percent(level.mean) : "–"}</td><td className="rep-more-cell" data-up={up || undefined}>{signed(level?.by ?? null)}</td></>;
  };
  const head = (of: "cpu" | "mem") => week ? <><th scope="col"><i>{say("mean")}</i><u>{words.average(words[of])}</u></th><th scope="col" className="rep-more-cell">{say("max")}</th><th scope="col" className="rep-more-cell">{say("byWeek")}</th></>
    : <><th scope="col" className="rep-more-cell">{say("weeks")}</th><th scope="col"><i>{say("monthMean")}</i><u>{words.average(words[of])}</u></th><th scope="col" className="rep-more-cell">{say("byMonth")}</th></>;
  return <table>
    <thead><tr><td></td>{(["cpu", "mem"] as const).map(of => <th key={of} colSpan={3} scope="colgroup"><span>{words[of]}</span></th>)}<th colSpan={span} scope="colgroup"><span>{say("disk")}</span></th><td></td></tr>
      <tr><th scope="col">{words.server}</th>{head("cpu")}{head("mem")}{week && <th scope="col" className="rep-more-cell">{say("name")}</th>}<th scope="col"><i>{say("used")}</i><u>{words.disk}</u></th><th scope="col" className="rep-more-cell">{say(week ? "inWeek" : "inMonth")}</th><th scope="col" className="rep-more-cell">{words.away}</th></tr></thead>
    <tbody>{servers.map((one, i) => { const { uid, name, depth, disk, away } = one; return <tr key={uid} data-rest={i >= SERVERS && !all || undefined}>
      <th scope="row" style={{ "--in": Math.min(4, depth) } as React.CSSProperties}>{name}</th>{cells(one, "cpu")}{cells(one, "mem")}
      {week && <td className="rep-more-cell rep-path"><bdi dir="ltr" title={disk?.name ?? undefined}>{disk?.name ?? "–"}</bdi></td>}<td data-up={(disk?.used ?? 0) >= HIGH || undefined}>{disk ? percent(disk.used) : "–"}</td><td className="rep-more-cell">{signed(disk?.by ?? null, 1)}</td>
      <td className="rep-more-cell" data-some={away > 0 || undefined}>{away > 0 ? duration(away, lang) : words.never}</td></tr>; })}</tbody></table>;
}
