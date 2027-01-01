import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Dropdown } from "@/components/Dropdown";
import { useAuth } from "@/lib/auth/AuthProvider";
import { labelEvent, type EventDetail as Detail } from "@/lib/data-source/api";
import { useDorack } from "@/lib/data-source/DorackData";
import { axisTicks } from "@/features/lab/usage-view";
import { LABELS, type EventLabel, type Line } from "../../../../api/src/usage/events";
import { useEventText } from "./event-text";
import { EventRunbook } from "./EventRunbook";
import { placed } from "./lane-rows";
import { spotOf } from "./Lanes";
import { Note, percent, Sign, Spark, useSizes, useWhen } from "./parts";
import { explained } from "./record";
import { mbps } from "./live";
import { dayOf, MINUTE } from "./range";
import { useSpell } from "./RangePicker";

const CHARTS = 5, PROCESSES = 5;
interface Process { name: string; count: number; cpu: number; memory: number }

export function EventDetail({ event, onTopology, onRunbook, onEvent }: { event: Detail; onTopology: (id: string) => void; onRunbook: (id: string) => void; onEvent: (id: string) => void }) {
  const { t, i18n } = useTranslation(), { canEdit } = useAuth(), { NODES, RUNBOOKS } = useDorack(), { clock, lasted, moment } = useWhen(), text = useEventText(), spell = useSpell(), { memoryOf, rate } = useSizes(), cache = useQueryClient();
  const [writing, setWriting] = useState(false), [saved, setSaved] = useState("");
  const place = text.idOf(event.uid), name = text.nameOf(event), node = place ? NODES[place] : undefined, { id, from, to, causes } = event;
  const label = useMutation({ mutationFn: (value: EventLabel | null) => labelEvent(id, value), onSuccess: ({ label }) => {
    cache.setQueryData<Detail | null>(["monitoring", "event", id], old => old && { ...old, label });
    void cache.invalidateQueries({ queryKey: ["monitoring", "find"] });
    void cache.invalidateQueries({ queryKey: ["monitoring", "choices"] });
  } });
  const today = dayOf(from) === dayOf(Date.now()), span = to === null ? t("monitoring.from", { time: moment(from) }) : event.kind === "boot" || to - from < MINUTE ? (today ? clock(from) : spell({ from, to: from + 1 }))
    : today && dayOf(to) === dayOf(from) ? clock(from) + " – " + clock(to) : spell({ from, to });
  const books = Object.values(RUNBOOKS), own = books.filter(book => book.meta?.event === id), about = place ? books.filter(book => book.nodeRefs.includes(place) && !own.includes(book)) : [];
  const [first, ...others] = causes ?? [], processes = event.kept?.processes?.find(one => one.uid === event.own);
  const day = (at: number) => dayOf(at) === dayOf(from) ? "" : new Date(at).toLocaleDateString(i18n.language, { day: "numeric", month: "numeric" }) + " ";
  const link = (book: typeof books[number]) => <button type="button" key={book.id} data-book={book.id} onClick={() => onRunbook(book.id)}><Sign name="book" /><span>{book.title}</span></button>;
  const alike = (some: Detail["before"], title: string) => some.count > 0 && <section><h4>{title}</h4><p>{t("monitoring.history.alike", { count: some.count })}</p>
    <div className="hist-links">{some.events.map(one => <button type="button" className="mon-link" key={one.id} onClick={() => onEvent(one.id)}>{spell({ from: one.from, to: one.from + 1 })}{one.to !== null && one.to - one.from >= MINUTE && " · " + lasted(one.to - one.from)}</button>)}</div></section>;
  const done = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (saved) done.current?.querySelector("button")?.focus(); }, [saved]);

  return <article className="hist-event" data-testid="event" data-event={id}>
    <header>
      <div><h2 tabIndex={-1}>{name} {text.what(event)}</h2><p>{[span, text.length(event)].filter(Boolean).join(" · ")}</p></div>
      <div className="hist-acts">
        {node && <button type="button" className="mon-icon" aria-label={t("monitoring.showOnMap")} title={t("monitoring.showOnMap")} onClick={() => onTopology(place!)}><Sign name="map" /></button>}
        {canEdit ? <><Dropdown className="hist-label" testId="event-label" ariaLabel={t("monitoring.label.title")} value={event.label ?? ""} placeholder={t("monitoring.label.set")} disabled={label.isPending} onChange={value => label.mutate(LABELS.find(one => one === value) ?? null)}
          options={[...LABELS.map(one => ({ value: one, label: t("monitoring.label." + one) })), ...(event.label ? [{ value: "none", label: t("monitoring.label.none") }] : [])]} />
        <button type="button" className="mon-btn mon-go" onClick={() => setWriting(true)} data-testid="event-runbook"><Sign name="book" />{t("monitoring.record.open")}</button></> : event.label && <span className="hist-marked" data-label={event.label}>{t("monitoring.label." + event.label)}</span>}
      </div>
    </header>
    {label.isError && <Note alert>{t("monitoring.settings.saveFailed")}</Note>}
    {saved && <p className="hist-saved" role="status" ref={done}>{t("monitoring.record.saved")} <button type="button" className="mon-link" onClick={() => onRunbook(saved)}>{t("monitoring.record.read")}</button></p>}
    {!causes && explained(event.kind) && Date.now() - from < 10 * MINUTE && <p className="mon-quiet">{t("monitoring.cause.soon")}</p>}
    {causes && explained(event.kind) && <section className="hist-cause" data-testid="causes"><h3>{t("monitoring.cause.title")}</h3>
      {first ? <div><p><i data-sure={first.sure}>{t(first.sure ? "monitoring.cause.sure" : "monitoring.cause.likely")}</i><b>{text.cause(first)}</b></p><ul>{first.why.map((why, i) => <li key={i}>{text.why(why, first)}</li>)}</ul></div>
        : <div><p><i>{t("monitoring.cause.unknown")}</i><b>{t("monitoring.cause.nothing")}</b></p><ul>{text.looked(event).map(line => <li key={line}>{line}</li>)}</ul></div>}
      {others.map(one => <div key={one.key}><p><i data-sure={one.sure}>{t(one.sure ? "monitoring.cause.sure" : "monitoring.cause.likely")}</i><b>{text.cause(one)}</b></p><ul>{one.why.map((why, i) => <li key={i}>{text.why(why, one)}</li>)}</ul></div>)}
    </section>}
    <div className="hist-three">
      <section className="hist-order"><h4>{t("monitoring.history.order")}</h4>
        <ol>{event.steps.map((step, i) => <li key={i} data-key={step.who ? "also" : step.key}><time>{day(step.at)}{clock(step.at)}</time><span>{text.step(step, event)}</span></li>)}</ol></section>
      <section className="hist-same"><h4>{t("monitoring.history.same")}</h4><Charts key={id} event={event} /></section>
      <div className="hist-more">
        {processes && <section><h4>{t("monitoring.history.processes", { name: event.kept!.servers.find(one => one.uid === event.own)?.name })}</h4><p>{t("monitoring.history.lastValues", { time: day(processes.at) + clock(processes.at) })}</p>
          <table className="mon-processes"><thead><tr><th scope="col">{t("monitoring.process")}</th><th scope="col">CPU</th><th scope="col">{t("usage.names.mem")}</th></tr></thead>
            <tbody>{(processes.list as Process[]).slice(0, PROCESSES).map(({ name, count, cpu, memory }, i) => <tr key={name + i}><td>{name}{count > 1 && <small> ×{count}</small>}</td><td>{rate(cpu)}%</td><td>{memoryOf(memory)}</td></tr>)}</tbody></table></section>}
        {alike(event.before, t("monitoring.history.before"))}{alike(event.after, t("monitoring.history.after"))}
        {own.length + about.length > 0 && <section className="mon-books"><h4>{t("runbook.title")}</h4>{own.map(link)}{about.slice(0, 5).map(link)}</section>}
      </div>
    </div>
    {writing && <EventRunbook event={event} onClose={() => setWriting(false)} onSaved={book => { setWriting(false); setSaved(book); }} />}
  </article>;
}

const COUNT = { cpu: 0, mem: 1, disk: 2, gpu: 3, vram: 4, netIn: 5, netOut: 6 } as const;
/** The minutes around it, of the server and of those it has to do with, under one line. */
function Charts({ event }: { event: Detail }) {
  const { t } = useTranslation(), { clock } = useWhen(), { rate } = useSizes(), text = useEventText(), { kept, own, marks, causes } = event;
  const [part, setPart] = useState(0), [at, setAt] = useState<number | null>(null), span = kept?.spans[Math.min(part, kept.spans.length - 1)];
  const cause = causes?.find(one => ["memory", "oom", "cpu", "disk"].includes(one.key))?.key;
  const charts = useMemo(() => {
    if (!kept || !span) return [];
    // What may have been the cause comes first, and the disk only then.
    const wanted: Line["key"][] = cause === "disk" ? ["disk", "cpu", "mem"] : cause === "cpu" ? ["cpu", "mem"] : ["mem", "cpu"];
    // Of several disks the one that the values are about.
    const other = (line: Line) => line.key === "disk" && line.name !== event.machine?.disk && span.lines.some(one => one.uid === own && one.key === "disk" && one.name === event.machine?.disk);
    return kept.servers.flatMap(server => span.lines.filter(line => line.uid === server.uid && (server.uid === own ? wanted.includes(line.key) && !other(line) || line.key === "gpu" : line.key === "cpu"))
      .sort((a, b) => server.uid === own ? (wanted.indexOf(a.key) + 9) % 9 - (wanted.indexOf(b.key) + 9) % 9 || COUNT[a.key] - COUNT[b.key] || (a.gpu ?? 0) - (b.gpu ?? 0) : 0)
      .map(line => ({ server, line }))).slice(0, CHARTS);
  }, [kept, span, own, cause, event.machine?.disk]);
  if (!kept || !span || !charts.length) return <p>{t("monitoring.history.noMinutes")}</p>;
  const size = Math.max(...charts.map(({ line }) => line.v.length)), to = span.from + Math.max(1, size - 1) * MINUTE, view = { from: span.from, to };
  const before = event.machine?.at === undefined ? Math.floor((event.from - span.from) / MINUTE) - 1 : Math.round((event.machine.at - span.from) / MINUTE), start = before >= 0 && before < size ? before : size - 1;
  // Where its last value stands. A minute may be missing just before.
  const known = Array.from({ length: 6 }, (_, i) => start - i).find(i => typeof charts[0].line.v[i] === "number") ?? start, looked = at ?? known, left = looked / Math.max(1, size - 1) * 100;
  const move = (e: React.PointerEvent) => {
    const plot = e.currentTarget.querySelector(".hist-plot")!.getBoundingClientRect(), share = (e.clientX - plot.left) / plot.width;
    setAt(share < 0 || share > 1 ? null : Math.round(share * (size - 1)));
  };
  const name = ({ key, gpu, name: disk }: Line) => ({ gpu: "GPU" + (gpu && gpu > 1 ? " " + gpu : ""), vram: "VRAM", netIn: t("monitoring.network"), netOut: t("monitoring.network") } as Record<string, string>)[key] ?? text.named(key, disk);
  const value = ({ key, v }: Line) => key === "netIn" || key === "netOut" ? rate(mbps(v[looked])) + " Mbps" : percent(v[looked]);
  return <>
    <div className="hist-same-head"><p>{t(kept.servers.length > 1 ? "monitoring.history.together" : "monitoring.history.alone")}</p>
      {kept.spans.length > 1 && <div className="mon-seg" role="group" aria-label={t("monitoring.history.same")}>{kept.spans.map((one, i) => <button type="button" key={one.from} aria-pressed={i === part} onClick={() => { setPart(i); setAt(null); }}>
        {t(i ? event.to === null ? "monitoring.history.now" : "monitoring.history.atEnd" : "monitoring.history.atStart")}</button>)}</div>}</div>
    <div className="hist-charts" onPointerMove={move} onPointerLeave={e => { if (e.pointerType !== "touch") setAt(null); }}>
      {charts.map(({ server, line }) => <div className="hist-chart" key={server.uid + line.key + (line.gpu ?? line.name ?? "")}>
        <div><b>{server.name}</b><span>{name(line)}</span><strong>{value(line)}</strong></div>
        <div className="hist-plot" aria-hidden="true"><Spark values={line.v} height={40} />
          {placed(marks.filter(mark => mark.uid === server.uid && (mark.kind !== "failed" || mark.checkKey !== "infra")), view).map((mark, i) => <i key={i} data-kind={mark.kind} style={spotOf(mark, 3)} />)}
          <i data-kind="cursor" style={{ left: left + "%" }} /></div>
      </div>)}
      <div className="hist-times" aria-hidden="true">{axisTicks(view, true).at.map(one => <time key={one} style={{ left: (one - view.from) / (view.to - view.from) * 100 + "%" }}>{clock(one)}</time>)}</div>
      <input type="range" className="mon-unseen" min={0} max={size - 1} value={looked} aria-label={t("usage.read")} onChange={e => setAt(Number(e.target.value))} onBlur={() => setAt(null)}
        aria-valuetext={clock(span.from + looked * MINUTE) + ": " + charts.map(({ server, line }) => server.name + " " + name(line) + " " + value(line)).join(", ")} />
      <p className="hist-read">{clock(span.from + looked * MINUTE)}</p>
    </div>
  </>;
}
