import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { inUnits, unitGap } from "@/i18n/units";
import type { LiveValues } from "@/lib/data-source/api";
import { decimal } from "../../../../api/src/lib/languages";
import { HIGH } from "./live";

export function useMedia(query: string) {
  const [on, setOn] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query), changed = () => setOn(media.matches);
    changed();
    media.addEventListener("change", changed);
    return () => media.removeEventListener("change", changed);
  }, [query]);
  return on;
}

export const percent = (value: number | null | undefined) => value === null || value === undefined ? "–" : Math.round(value) + "%";
export const isHigh = (value: number | null | undefined) => (value ?? 0) >= HIGH;
/** Sizes are kept in GB, as the gauges of a node show them. */
export function useSizes() {
  const { i18n } = useTranslation(), fixed = (value: number, digits = 1) => decimal(i18n.language, value.toFixed(digits));
  /** One decimal for a small number, if it has any. */
  const rate = (value: number | null) => value === null ? "–" : value < 10 ? decimal(i18n.language, String(Math.round(value * 10) / 10)) : String(Math.round(value));
  const size = (gb: number) => gb >= 1000 ? fixed(gb / 1024) + "\u00a0TB" : fixed(gb, gb < 100 ? 1 : 0) + "\u00a0GB";
  const memoryOf = (bytes: number) => bytes >= 2 ** 30 ? fixed(bytes / 2 ** 30) + " GB" : Math.round(bytes / 2 ** 20) + " MB";
  function amount(share: number | null | undefined, total: number | null | undefined) {
    if (share === null || share === undefined || !total) return "";
    const [whole, unit] = total >= 1000 ? [total / 1024, "TB"] : [total, "GB"];
    return `${fixed(share / 100 * whole)} / ${fixed(whole)} ${unit}`;
  }
  return { rate, size, memoryOf, amount };
}
export const busiest = (live?: LiveValues) => live?.gpus?.length ? Math.max(...live.gpus.map(gpu => gpu.busy ?? 0)) : null;

export function useWhen() {
  const { t, i18n } = useTranslation(), lang = i18n.language, space = unitGap(lang);
  const clock = (at: number) => new Date(at).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const seconds = (at: number) => new Date(at).toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  const date = (at: number) => new Date(at).toLocaleDateString(lang, { month: "long", day: "numeric" });
  const day = (at: number) => new Date(at).toDateString();
  /** 13:48 today, "yesterday 23:40", or the date. */
  const moment = (at: number) => day(at) === day(Date.now()) ? clock(at)
    : day(at) === day(Date.now() - 86_400_000) ? new Intl.RelativeTimeFormat(lang, { numeric: "auto" }).format(-1, "day") + " " + clock(at) : date(at);
  const unit = (value: number, name: "minute" | "hour" | "day") => inUnits(lang, value, name);
  function lasted(ms: number) {
    const minutes = Math.max(1, Math.round(ms / 60_000)), hours = Math.floor(minutes / 60), days = Math.floor(hours / 24);
    if (days) return [unit(days, "day"), hours % 24 && days < 3 && unit(hours % 24, "hour")].filter(Boolean).join(space);
    return [hours && unit(hours, "hour"), (minutes % 60 || !hours) && hours < 10 && unit(minutes % 60, "minute")].filter(Boolean).join(space);
  }
  return { clock, seconds, date, moment, lasted, since: (at: number) => t("monitoring.from", { time: moment(at) }) };
}

// Unbroken stretches only: a minute without a value stays a hole.
export const Spark = memo(function Spark({ values, max = 100, height = 26 }: { values?: (number | null)[]; max?: number; height?: number }) {
  const last = Math.max(1, (values?.length ?? 60) - 1), y = (value: number) => (height - 1.5 - Math.min(1, value / max) * (height - 4)).toFixed(1);
  const parts: [number, number][][] = [];
  values?.forEach((value, i) => {
    if (value === null) return;
    if (!i || values[i - 1] === null) parts.push([]);
    parts.at(-1)!.push([i, value]);
  });
  return <svg className="mon-spark" viewBox={`0 0 ${last} ${height}`} preserveAspectRatio="none" height={height} aria-hidden="true">
    {parts.map(points => {
      const line = points.map(([x, value]) => x + " " + y(value)).join("L"), from = points[0][0], to = points.at(-1)![0];
      return <g key={from}>
        <path className="mon-area" d={`M${line}L${to} ${height}L${from} ${height}Z`} />
        <path className="mon-line" d={`M${line}${points.length < 2 ? "h.01" : ""}`} />
      </g>;
    })}
  </svg>;
});

export const Level = ({ value }: { value: number | null | undefined }) =>
  <i className="mon-level" aria-hidden="true"><i style={{ width: Math.min(100, value ?? 0) + "%" }} /></i>;

/** A place in the file system. If there is no room, the end of it says the most. */
export const Path = ({ text }: { text: string }) => <span className="mon-path"><bdi dir="ltr">{text}</bdi></span>;

const paths = {
  back: "M12 5 7 10l5 5M7.5 10H17", pause: "M7.5 5v10M12.5 5v10", play: "M7 4.500v11l8.5-5.500z",
  gear: "M3 6h8m4 0h2M3 14h2m4 0h8M11 6a2 2 0 1 0 4 0 2 2 0 0 0-4 0zM5 14a2 2 0 1 0 4 0 2 2 0 0 0-4 0z",
  look: "M9 15A6 6 0 1 0 9 3a6 6 0 0 0 0 12zm4.3-1.7L17 17", book: "M4 4.500A1.5 1.5 0 0 1 5.5 3H16v14H5.500A1.5 1.5 0 0 0 4 18.500zm0 0v14M7.5 7h5",
  map: "M7.5 4 3 6v10l4.5-2 5 2L17 14V4l-4.5 2zm0 0v10m5-8v10", close: "m5 5 10 10M5 15 15 5",
  print: "M6 8V3h8v5M6 14H4V8h12v6h-2M6 12h8v5H6z", trash: "M3.5 5.500h13M8 3h4M5.500 5.500l1 11.500h7l1-11.500", more: "M4.500 9.500v1M10 9.500v1M15.500 9.500v1", mail: "M3 5h14v10H3zM3 6l7 5 7-5",
  file: "M10 3v9.500m-4-4 4 4 4-4M4 16.500h12",
  history: "M3 10h3l2.5-5 3.5 10 2-5h3", calendar: "M3.5 5h13v11.5h-13zM3.5 8.5h13M7 3v3.5M13 3v3.5", left: "m12 5-5 5 5 5", right: "m8 5 5 5-5 5",
};
export const Sign = ({ name }: { name: keyof typeof paths }) => <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor"
  strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;

export const Note = ({ children, alert }: { children: ReactNode; alert?: boolean }) => <p className="mon-note" role={alert ? "alert" : undefined}>{children}</p>;

/** A button that opens a few more below it. */
export function Drop({ name, label, text, testId, children }: { name: keyof typeof paths; label: string; text?: boolean; testId: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false), place = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null);
  const close = () => { setOpen(false); button.current?.focus(); };
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => { if (!place.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  return <div className="mon-drop" ref={place} onKeyDown={e => { if (open && e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } }} onBlur={e => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
    <button type="button" className="mon-btn" ref={button} data-text={text || undefined} aria-expanded={open} aria-label={label} title={text ? undefined : label} data-testid={testId} onClick={() => setOpen(!open)}><Sign name={name} />{text && <span>{label}</span>}</button>
    {open && <div className="mon-menu">{children(close)}</div>}</div>;
}
