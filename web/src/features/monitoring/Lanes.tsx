import { memo, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { NodeIcon } from "@/components/icons/NodeIcon";
import type { HistoryMark, MonitoringEvent, MonitoringHistory } from "@/lib/data-source/api";
import { axisTicks } from "@/features/lab/usage-view";
import { averageOf, fewOf, heatOf, marksFor, mix, placed, runsOf, type Lane, type Placed } from "./lane-rows";
import { HIGH } from "./live";
import { percent, useWhen } from "./parts";
import { DAY, HOUR, MINUTE } from "./range";

const MOST = 24;
const SAID = { silent: "lost", boot: "boot", maintenance: "maintenance", failed: "failed" };
/** What is too short to be seen gets some pixels, and those stay inside at the end. */
export const spotOf = ({ left, width }: { left: number; width: number }, least: number) => ({ left: `min(${left}%, 100% - ${least}px)`, width: width + "%", minWidth: least });

const Strip = memo(function Strip({ values, peaks, wide, marks }: { values: (number | null)[]; peaks: boolean[]; wide: number; marks: Placed[] }) {
  return <div className="hist-strip" aria-hidden="true">
    <svg viewBox={`0 0 ${wide} 1`} preserveAspectRatio="none">{heatOf(values).map(({ shade, d }) => <path key={shade} d={d} fillOpacity={shade} />)}</svg>
    {marks.map((mark, i) => <i key={i} data-kind={mark.kind} data-part={mark.part} style={spotOf(mark, 5)} />)}
    {runsOf(peaks).map(([at, length]) => <i key={"p" + at} data-kind="peak" style={{ left: at / wide * 100 + "%", width: length / wide * 100 + "%" }} />)}
  </div>;
});

/** A line of colour for each server, all over the same time. */
export function Lanes({ lanes: all, data, view, name, serverOf, event, narrow, live, onFold, onLook }: {
  lanes: Lane[]; data?: MonitoringHistory; view: { from: number; to: number; every: number }; name: string; serverOf: (uid: string) => string | undefined;
  event?: Pick<MonitoringEvent, "uid" | "from" | "to">; narrow: boolean; live: boolean; onFold: (key: string) => void;
  /** Somebody clicked at a time, in the line of these servers. */
  onLook: (at: number, uids: string[], near: number) => void;
}) {
  const { t, i18n } = useTranslation(), { clock } = useWhen(), [at, setAt] = useState<number | null>(null), over = useRef<HTMLDivElement>(null), [whole, setWhole] = useState(false);
  const { from, to } = view, size = view.every * MINUTE, wide = (to - from) / size, last = Math.max(0, Math.ceil(wide) - 1);
  const hot = event && serverOf(event.uid), marks = useMemo(() => marksFor(all, (data?.marks ?? []) as HistoryMark[], serverOf), [all, data, serverOf]);
  const lanes = whole ? all : fewOf(all, MOST, lane => !!marks.get(lane.key)?.length || !!hot && lane.uids.includes(hot)), left = all.length - lanes.length, shown = lanes.map(lane => lane.key).join();
  const rows = useMemo(() => {
    return lanes.map(lane => {
      const { mean, peaks } = mix(lane.uids.map(uid => data?.servers[uid]), HIGH);
      return { lane, mean, peaks, average: averageOf(mean), marks: placed(marks.get(lane.key) ?? [], { from, to }) };
    });
  }, [all, shown, marks, data, from, to]);
  const ticks = useMemo(() => axisTicks({ from, to }, narrow), [from, to, narrow]);
  const month = (value: number) => new Date(value).toLocaleDateString(i18n.language, new Date(value).getMonth() ? { month: "short" } : { year: "numeric" });
  const day = (value: number) => new Date(value).toLocaleDateString(i18n.language, { month: "short", day: "numeric" });
  const say = (value: number) => ticks.unit === "month" ? month(value) : ticks.unit === "day" || new Date(value).getHours() + new Date(value).getMinutes() === 0 ? day(value) : clock(value);
  const time = (i: number) => { const value = from + i * size; return view.every >= 1440 ? day(value) : to - from > 1.5 * DAY ? day(value) + " " + clock(value) : clock(value); };
  const place = (e: React.PointerEvent | React.MouseEvent) => {
    const { left, width } = over.current!.getBoundingClientRect(), share = (e.clientX - left) / width;
    return share < 0 || share > 1 || !width ? null : { i: Math.min(last, Math.floor(share * wide)), at: from + share * (to - from), pixel: (to - from) / width };
  };
  const near = (value: number) => (value - from) / (to - from) * 100;
  const pick = event && { left: Math.max(0, near(event.from)), right: Math.min(100, near(event.to ?? to)) };
  const has = (kind: string) => rows.some(row => row.marks.some(mark => mark.kind === kind)), unit = view.every < 60 ? "minute" : view.every < 1440 ? "hour" : "day", steps = view.every / { minute: 1, hour: 60, day: 1440 }[unit];
  return <><section className="hist-lanes" data-testid="lanes" aria-label={t("monitoring.history.lanes", { name })} aria-busy={!data}
    onPointerMove={e => { const found = place(e); if (found?.i !== at) setAt(found?.i ?? null); }} onPointerLeave={e => { if (e.pointerType !== "touch") setAt(null); }}
    onClick={e => {
      const found = place(e), key = (e.target as Element).closest<HTMLElement>("[data-lane]")?.dataset.lane, row = rows.find(row => row.lane.key === key);
      if (found && row && !(e.target as Element).closest("button")) onLook(found.at, row.lane.uids, found.pixel * 8);
    }}>
    {rows.map(({ lane, mean, peaks, marks, average }) => <div className="hist-lane" key={(lane.inside ? "in/" : "") + lane.key} data-lane={lane.key} data-inside={lane.inside || undefined} data-hot={hot && lane.uids.includes(hot) || undefined}>
      {lane.group ? <button type="button" className="hist-fold" aria-expanded={lane.open} onClick={() => onFold(lane.key)}><span>{lane.name || t("monitoring.history.others")}</span><small>{lane.uids.length}</small></button>
        : <div><NodeIcon node={lane.server!.node} size={16} /><span>{lane.name}</span></div>}
      <Strip values={mean} peaks={peaks} wide={wide} marks={marks} />
      <b>{percent(at === null ? average : mean[at])}</b>
    </div>)}
    <div className="hist-axis"><span /><div>{ticks.at.map(value => <time key={value} style={{ left: near(value) + "%" }}>{say(value)}</time>)}</div>
      <b>{at === null ? t("monitoring.history.average") : ""}</b></div>
    <div className="hist-over" ref={over} aria-hidden="true">
      {pick && pick.right > 0 && pick.left < 100 && <div className="hist-pick" style={spotOf({ left: pick.left, width: Math.max(0, pick.right - pick.left) }, 7)} />}
      {at !== null && <div className="hist-at" style={{ left: Math.min(100, (at + .5) / wide * 100) + "%" }}><span>{live && at === last && size <= HOUR ? t("monitoring.history.now") : time(at)}</span></div>}
    </div>
    {/* The arrow keys move the line, and a screen reader hears what it passes. */}
    <input type="range" className="mon-unseen" min={0} max={last} value={at ?? last} aria-label={t("usage.read")} onChange={e => setAt(Number(e.target.value))} onBlur={() => setAt(null)}
      aria-valuetext={at === null ? undefined : time(at) + ": " + rows.slice(0, 12).map(({ lane, mean }) => lane.name + " " + percent(mean[at])).join(", ")} />
  </section>
    {(left > 0 || whole) && <button type="button" className="mon-btn hist-older" onClick={() => setWhole(!whole)}>{whole ? t("monitoring.history.fewerLanes") : t("monitoring.history.moreLanes", { count: left })}</button>}
    <p className="hist-legend" aria-hidden="true"><span>{name} 0% <i data-kind="heat" /> 100%</span>
      {Object.entries(SAID).filter(([kind]) => has(kind)).map(([kind, said]) => <span key={kind}><i data-kind={kind} />{t("monitoring.what." + said)}</span>)}
      {rows.some(row => row.peaks.includes(true)) && <span><i data-kind="peak" />{t("monitoring.history.peak")}</span>}
      <em>{t("monitoring.history.grain", { time: new Intl.NumberFormat(i18n.language, { style: "unit", unit, unitDisplay: "long" }).format(steps) })}</em></p></>;
}
