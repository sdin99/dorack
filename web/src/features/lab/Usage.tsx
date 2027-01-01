import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { gap } from "@/i18n/units";
import { fetchUsage, type UsageHistory, type UsageSeries } from "@/lib/data-source/api";
import { DismissOnBack } from "@/lib/DismissOnBack";
import { RANGES, type Range } from "../../../../api/src/usage/samples";
import { axisTicks, momentAt, placeLabels, seriesId, stretches, type Moment } from "./usage-view";
import { diskName } from "../monitoring/Disks";
import "./Usage.css";

export const useUsage = (uid: string, range: Range, on: boolean) => useQuery({
  queryKey: ["usage", uid, range], queryFn: () => fetchUsage(uid, range), enabled: on, refetchInterval: 60_000,
  // Another range of the same node may stay until the new one is there. Another node may not.
  placeholderData: (data, query) => query?.queryKey[1] === uid ? data : undefined,
});
export const hasHistory = (data?: UsageHistory) => !!data && (data.series.length > 0 || data.marks.length > 0);

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

const onResize = (changed: () => void) => {
  addEventListener("resize", changed);
  return () => removeEventListener("resize", changed);
};
/** All charts and their one time axis in the window at once, where that leaves enough to see. */
function useChartHeight(count: number) {
  const tall = useSyncExternalStore(onResize, () => innerHeight);
  return Math.round(Math.min(110, Math.max(56, (tall - 215) / Math.max(1, count) - 41)));
}

// One stretch for every time without a hole, so that a hole stays one.
function Plot({ data, series, width, height, left = 0, small = false }: {
  data: UsageHistory; series?: UsageSeries; width: number; height: number; left?: number; small?: boolean;
}) {
  const hatch = "usage" + useId().replace(/\W/g, "");
  const x = scale(data, width, left), y = (value: number) => height - 1 - value / 100 * (height - 6);
  const point = (at: number, value: number) => x(at).toFixed(1) + " " + y(value).toFixed(1);
  const parts = series ? stretches(data, series) : [], last = parts.at(-1)?.at(-1);
  return <>
    <defs><pattern id={hatch} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <line x1="0" x2="0" y1="0" y2="5" className="usage-hatch" /></pattern></defs>
    {data.marks.filter(mark => mark.kind !== "boot").map(({ kind, from, to }) => {
      const start = x(from), size = Math.max(2, x(to) - start);
      return <g key={kind + from} data-mark={kind}>
        <rect className={"usage-band usage-band--" + kind} x={start} width={size} height={height} />
        {kind === "silent" && <rect x={start} width={size} height={height} fill={`url(#${hatch})`} />}
      </g>;
    })}
    {parts.map(points => {
      const [first] = points, end = points.at(-1)!, line = points.map(p => point(p.at, p.mean)).join("L");
      // A reading on its own has no length. Give it some, so it can be seen.
      const path = "M" + line + (points.length < 2 ? "h.01" : "");
      return <g key={first.at}>
        {!small && series!.max && <path className="usage-peak" d={`M${points.map(p => point(p.at, p.max ?? p.mean)).join("L")}L${[...points].reverse().map(p => point(p.at, p.mean)).join("L")}Z`} />}
        <path className="usage-area" d={`M${line}L${x(end.at).toFixed(1)} ${height - 1}L${x(first.at).toFixed(1)} ${height - 1}Z`} />
        <path className="usage-line" d={path} />
      </g>;
    })}
    {!small && data.marks.filter(mark => mark.kind === "boot").map(({ from }) =>
      <line key={from} className="usage-boot" x1={x(from)} x2={x(from)} y1="0" y2={height} />)}
    {/* Only while the newest reading is a new one. */}
    {last && data.to - last.at <= data.apart && <circle className="usage-now" cx={x(last.at)} cy={y(last.mean)} r="3.5" />}
  </>;
}
const scale = (data: UsageHistory, width: number, left: number) => (at: number) =>
  left + Math.min(1, Math.max(0, (at - data.from) / (data.to - data.from))) * Math.max(1, width - left - 5);

/** The last 24 hours beside a gauge. The button of the section does the same for the keyboard. */
export function SmallUsage({ data, id, onOpen }: { data: UsageHistory; id: string; onOpen: () => void }) {
  const [ref, width] = useWidth();
  return <div className="usage-small" ref={ref} aria-hidden="true" onClick={onOpen} data-testid={"usage-small-" + id}>
    {width > 0 && <svg width={width} height="38"><Plot data={data} series={data.series.find(one => seriesId(one) === id)} width={width} height={38} small /></svg>}
  </div>;
}

const LEFT = 34;
export function UsageDialog({ uid, name, first, onClose }: { uid: string; name: string; first?: string; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const ref = useRef<HTMLDialogElement>(null), outside = useRef(false), title = useId();
  const [range, setRange] = useState<Range>("24h");
  const { data, isError, isPlaceholderData, refetch } = useUsage(uid, range, true);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[aria-pressed=true]")?.focus();
    // Close while still connected, so the browser gives the focus back.
    return () => dialog.close();
  }, []);
  const has = (kind: string) => !!data?.marks.some(mark => mark.kind === kind);
  const day = new Intl.DateTimeFormat(i18n.language, { dateStyle: "long", timeStyle: "short", hourCycle: "h23" });
  return <dialog className="usage-dialog" ref={ref} aria-labelledby={title} data-testid="usage"
    onPointerDown={e => { outside.current = e.target === e.currentTarget; }}
    onClick={e => { if (outside.current && e.target === e.currentTarget) onClose(); outside.current = false; }}
    onCancel={e => { e.preventDefault(); onClose(); }}>
    <DismissOnBack dismiss={onClose} />
    <article>
      <header>
        <h2 id={title}>{t("usage.window", { name })}</h2>
        <div className="usage-ranges" role="group" aria-label={t("usage.range")}>
          {(Object.keys(RANGES) as Range[]).map(one => <button type="button" key={one} aria-pressed={range === one} onClick={() => setRange(one)}>
            {t(`usage.ranges.${one}`)}</button>)}
        </div>
        <button type="button" className="usage-close" aria-label={t("action.close")} onClick={onClose}>×</button>
      </header>
      {!data ? isError
        ? <Said>{t("usage.failed")} <button type="button" onClick={() => void refetch()}>{t("usage.retry")}</button></Said>
        : <Said busy />
        : !hasHistory(data) ? <Said>{t("usage.empty")}</Said>
        : <>
          <Charts key={data.range} data={data} first={first} stale={isPlaceholderData} />
          <div className="usage-legend">
            <span><i className="usage-key-line" />{t("usage.mean")}</span>
            <span><i className="usage-key-peak" />{t("usage.max")}</span>
            {(["silent", "maintenance", "away"] as const).filter(has).map(kind =>
              <span key={kind}><i className={"usage-key-" + kind} />{t(`usage.marks.${kind}`)}{kind === "away" && gap(i18n.language) + t("usage.awayWhy")}</span>)}
          </div>
          {data.since !== null && data.since > data.from + data.apart && <p className="usage-since">{t("usage.since", { time: day.format(data.since) })}</p>}
        </>}
    </article>
  </dialog>;
}
const Said = ({ children, busy }: { children?: ReactNode; busy?: boolean }) => <div className="usage-said" aria-busy={busy}>{children}</div>;

// Small multiples on one time axis, and one line across all of them.
function Charts({ data, first, stale }: { data: UsageHistory; first?: string; stale: boolean }) {
  const { t, i18n } = useTranslation();
  const [ref, width] = useWidth();
  const [cursor, setCursor] = useState<number | null>(null);
  const lang = i18n.language, narrow = width < 520, height = useChartHeight(data.series.length);
  const x = scale(data, width, LEFT), long = data.to - data.from > 48 * 3600_000;
  const clock = new Intl.DateTimeFormat(lang, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const full = new Intl.DateTimeFormat(lang, { month: "short", day: "numeric", ...(data.every < 86_400_000 && { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) });
  const day = new Intl.DateTimeFormat(lang, { month: "long", day: "numeric" });
  const moment = cursor === null ? null : momentAt(data, cursor);
  const several = data.series.filter(one => one.key === "gpu" || one.key === "vram").some(one => one.gpu > 1);
  // With a single disk its place says nothing.
  const disks = data.series.filter(one => one.key === "disk").length > 1;
  const nameOf = (one: UsageSeries) => t(`usage.names.${one.key}`) + (several && one.gpu ? " " + one.gpu : "") + (disks && one.path ? " " + diskName({ path: one.path, label: one.label }) : "");
  const happened = ({ mark, cause, boots }: Moment) => [mark && t(`usage.marks.${mark}`), cause && t(`usage.causes.${cause}`), ...boots.map(at => t("usage.booted", { time: clock.format(at) }))].filter(Boolean).join(" · ");
  const percent = (value: number | null | undefined) => value === null || value === undefined ? "–" : Math.round(value) + "%";

  // Open at the chart that was pressed.
  useEffect(() => {
    if (first && data.series.findIndex(one => seriesId(one) === first) > 1) ref.current?.querySelector(`[data-series="${CSS.escape(first)}"]`)?.scrollIntoView({ block: "center" });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function point(event: PointerEvent) {
    const box = ref.current!.getBoundingClientRect(), share = (event.clientX - box.left - LEFT) / (width - LEFT - 5);
    setCursor(data.from + Math.min(1, Math.max(0, share)) * (data.to - data.from));
  }
  function key(event: KeyboardEvent) {
    const move = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -12, PageUp: 12 }[event.key];
    const to = event.key === "Home" ? data.from : event.key === "End" ? data.to : move && (moment?.at ?? data.to) + move * data.every;
    if (!to) return;
    event.preventDefault();
    setCursor(Math.min(data.to, Math.max(data.from, to)));
  }
  const at = moment?.at ?? data.to, spoken = momentAt(data, at);
  const said = [full.format(at), happened(spoken), ...data.series.map(one => spoken.index === null ? "" : `${nameOf(one)} ${percent(one.mean[spoken.index])}`)].filter(Boolean).join(", ");
  const ticks = axisTicks(data, narrow), last = data.series.length - 1;
  const tickText = new Intl.DateTimeFormat(lang, ticks.unit === "hour" ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } : ticks.unit === "day" ? { month: "numeric", day: "numeric" } : { month: "short" });
  const boots = data.marks.filter(mark => mark.kind === "boot");
  const labels = placeLabels(boots.map(({ from }) => ({ x: x(from), text: t("usage.booted", { time: (long ? full : clock).format(from) }) })), width);

  return <div className="usage-charts" ref={ref} data-stale={stale || undefined} tabIndex={0} role="slider" aria-label={t("usage.read")}
    aria-valuemin={data.from} aria-valuemax={data.to} aria-valuenow={at} aria-valuetext={said}
    onPointerDown={point} onPointerMove={point} onPointerLeave={e => { if (e.pointerType === "mouse") setCursor(null); }}
    onKeyDown={key} onBlur={() => setCursor(null)}>
    {width > 0 && (data.series.length ? data.series : [undefined]).map((one, i) => {
      // Without the line on it, a chart tells the latest reading.
      const index = moment ? moment.index : data.to - (data.at.at(-1) ?? 0) <= data.apart ? data.at.length - 1 : null;
      const mean = one && index !== null ? one.mean[index] : null, max = one && moment && index !== null ? one.max?.[index] : null;
      const total = one && index !== null ? one.total?.[index] : null;
      const sub = one && [mean !== null && total && amount(mean, total), max !== null && max !== undefined && t("usage.peak", { value: Math.round(max) }), !moment && one.goneSince && t("monitoring.disks.gone", { date: day.format(one.goneSince) })].filter(Boolean).join(" · ");
      const bottom = !one || i === last;
      return <div className="usage-chart" key={one ? seriesId(one) : "none"} data-series={one && seriesId(one)}>
        {one && <div className="usage-top"><b>{nameOf(one)}</b><span>{sub}</span><strong>{percent(mean)}</strong></div>}
        <svg width={width} height={height + (bottom ? 22 : 2)}>
          {[0, 50, 100].map(value => {
            const y = height - 1 - value / 100 * (height - 6);
            return <g key={value}><line className="usage-grid" x1={LEFT} x2={width} y1={y} y2={y} /><text className="usage-axis" x={LEFT - 8} y={y + 4} textAnchor="end">{value}</text></g>;
          })}
          <Plot data={data} series={one} width={width} height={height} left={LEFT} />
          {i === 0 && !moment && labels.map(({ x, text, anchor }) => <text key={x + text} className="usage-label" x={x} y="12" textAnchor={anchor}>{text}</text>)}
          {bottom && ticks.at.map(tick => <text key={tick} className="usage-axis" x={x(tick)} y={height + 17} textAnchor="middle">{tickText.format(tick)}</text>)}
          {moment && <line className="usage-cursor" x1={x(moment.at)} x2={x(moment.at)} y1="0" y2={height} />}
          {moment && mean !== null && <circle className="usage-now" cx={x(moment.at)} cy={height - 1 - mean / 100 * (height - 6)} r="4.5" />}
        </svg>
        {i === 0 && moment && <div className="usage-time" style={x(moment.at) > width / 2 ? { right: width - x(moment.at) + 8 } : { left: x(moment.at) + 8 }}>
          {[full.format(moment.at), happened(moment)].filter(Boolean).join(" · ")}</div>}
      </div>;
    })}
  </div>;
}

function amount(percent: number, total: number) {
  const [size, unit] = total >= 1000 ? [total / 1024, "TB"] : [total, "GB"];
  return `${(percent / 100 * size).toFixed(1)} / ${size.toFixed(1)} ${unit}`;
}
