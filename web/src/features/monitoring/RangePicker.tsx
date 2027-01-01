import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { rangeText } from "@/i18n/range";
import { fetchEventDays } from "@/lib/data-source/api";
import type { Conditions } from "../../../../api/src/usage/history";
import { Sign } from "./parts";
import { chosen, clockOf, dayOf, monthOf, moved, READY, weekOf, type Asked, type Span } from "./range";

/** "Dec 25, 14:20 – 26, 14:20", or only the days where the times say nothing. */
export function useSpell() {
  const { i18n } = useTranslation();
  return ({ from, to }: { from: number; to: number }, now = Date.now()) => {
    const days = dayOf(from) === from && dayOf(to) === to, long = days || to - from > 8 * 86_400_000, one = days && dayOf(to - 1) === from, year = [from, to - 1].some(at => new Date(at).getFullYear() !== new Date(now).getFullYear());
    const options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", ...(year && { year: "numeric" }), ...(one && { weekday: "long" }), ...(!long && { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) };
    return one ? new Date(from).toLocaleDateString(i18n.language, options) : rangeText(i18n.language, options, from, days ? to - 1 : to);
  };
}
const dateKey = (at: number) => { const day = new Date(at); return [day.getFullYear(), day.getMonth() + 1, day.getDate()].map(part => String(part).padStart(2, "0")).join("-"); };

export function RangePicker({ span, now, first, conditions, onPick }: { span: Span; now: number; first: number; conditions: Conditions; onPick: (asked: Asked) => void }) {
  const { t } = useTranslation(), spell = useSpell(), [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null);
  const before = moved(span, -1, now, first), after = moved(span, 1, now, first);
  const close = (back = true) => { setOpen(false); if (back) button.current?.focus({ preventScroll: true }); };
  const take = (asked: Asked) => { onPick(asked); close(); };
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) close(false); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  return <div className="hist-when" ref={box}>
    <button type="button" className="mon-btn hist-step" disabled={!before} aria-label={t("monitoring.history.previous")} title={t("monitoring.history.previous")} onClick={() => onPick(before!)}><Sign name="left" /></button>
    <button type="button" className="mon-btn hist-range" ref={button} aria-haspopup="dialog" aria-expanded={open} data-testid="history-range" onClick={() => setOpen(!open)}>
      <Sign name="calendar" />{span.name && <b>{t("monitoring.history.ready." + span.name)}</b>}<span data-alone={!span.name || undefined}>{spell(span, now)}</span></button>
    <button type="button" className="mon-btn hist-step" disabled={!after} aria-label={t("monitoring.history.next")} title={t("monitoring.history.next")} onClick={() => onPick(after!)}><Sign name="right" /></button>
    {!span.live && <button type="button" className="mon-btn hist-now" onClick={() => onPick({ range: "24h" })}>{t("monitoring.history.toNow")}</button>}
    {open && <Calendar span={span} now={now} first={first} conditions={conditions} onPick={take} onClose={close} />}
  </div>;
}

function Calendar({ span, now, first, conditions, onPick, onClose }: { span: Span; now: number; first: number; conditions: Conditions; onPick: (asked: Asked) => void; onClose: () => void }) {
  const { t, i18n } = useTranslation(), lang = i18n.language, ref = useRef<HTMLDivElement>(null), move = useRef<number | null>(null);
  const clock = (at: number) => new Date(at).toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const [start, setStart] = useState(() => dayOf(span.from)), [end, setEnd] = useState(() => dayOf(span.to - 1)), [half, setHalf] = useState(false), [month, setMonth] = useState(() => monthOf(span.to - 1));
  const [a, setA] = useState(() => clock(span.from)), [b, setB] = useState(() => dayOf(span.to) === span.to || span.live ? "23:59" : clock(span.to));
  const today = dayOf(now), grid = weekOf(month, first), weeks = Math.ceil(Math.round((monthOf(month, 1) - grid) / 86_400_000) / 7), cells = Array.from({ length: weeks * 7 }, (_, i) => dayOf(grid, i));
  const { data } = useQuery({ queryKey: ["monitoring", "days", grid, weeks, conditions], queryFn: () => fetchEventDays(grid, dayOf(grid, weeks * 7), conditions, Intl.DateTimeFormat().resolvedOptions().timeZone), placeholderData: keepPreviousData });
  const hits = new Set(data?.days), oldest = data?.oldest ? dayOf(data.oldest) : today, off = (day: number) => day > today || day < Math.min(oldest, start);
  const times = [clockOf(a), clockOf(b)], asked = times[0] && times[1] ? chosen(start, end, times[0], times[1]) : null;
  const full = new Intl.DateTimeFormat(lang, { dateStyle: "full" }), short = new Intl.DateTimeFormat(lang, { month: "short", day: "numeric", weekday: "short", ...(new Date(start).getFullYear() !== new Date(now).getFullYear() && { year: "numeric" }) });

  const pick = (day: number) => {
    if (!half) { setStart(day); setEnd(day); setA("00:00"); setB("23:59"); } else { setStart(Math.min(start, day)); setEnd(Math.max(start, day)); }
    setHalf(!half);
    if (monthOf(day) !== month) { setMonth(monthOf(day)); move.current = day; }
  };
  useLayoutEffect(() => { ref.current!.querySelector<HTMLElement>('[aria-pressed="true"], button')?.focus({ preventScroll: true }); }, []);
  useLayoutEffect(() => { if (move.current !== null) ref.current!.querySelector<HTMLElement>(`[data-day="${move.current}"]`)?.focus(); move.current = null; });
  const stop = cells.includes(end) && !off(end) ? end : cells.find(day => monthOf(day) === month && !off(day));
  function onDays(e: React.KeyboardEvent) {
    const day = Number((e.target as HTMLElement).dataset.day), by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (!day || !by) return;
    e.preventDefault();
    const next = dayOf(day, by);
    if (off(next)) return;
    move.current = next;
    setMonth(monthOf(next));
    ref.current!.querySelector<HTMLElement>(`[data-day="${next}"]`)?.focus();
  }
  const time = (value: string, set: (value: string) => void, label: string, hint: string) => <input value={value} inputMode="numeric" maxLength={5} placeholder={hint} aria-label={label} aria-invalid={!clockOf(value) || undefined}
    onChange={e => { const text = e.target.value.replace(/[^\d:]/g, ""); set(/^\d{4}$/.test(text) ? text.slice(0, 2) + ":" + text.slice(2) : text); }} onBlur={() => { const right = clockOf(value); if (right) set(right); }} />;
  return <div className="hist-pop hist-picker" role="dialog" aria-label={t("monitoring.history.range")} ref={ref} onKeyDown={e => { if (e.key === "Escape") { e.preventDefault(); onClose(); } }}>
    <div className="hist-ready">{READY.map(name => <button type="button" key={name} aria-pressed={span.name === name} onClick={() => onPick({ range: name })}>{t("monitoring.history.ready." + name)}</button>)}</div>
    <form onSubmit={e => { e.preventDefault(); if (asked) onPick(asked); }}>
      <header><button type="button" className="mon-icon" disabled={monthOf(month) <= monthOf(Math.min(oldest, start))} aria-label={t("monitoring.history.monthBefore")} onClick={() => setMonth(monthOf(month, -1))}><Sign name="left" /></button>
        <b aria-live="polite">{new Date(month).toLocaleDateString(lang, { year: "numeric", month: "long" })}</b>
        <button type="button" className="mon-icon" disabled={monthOf(month) >= monthOf(now)} aria-label={t("monitoring.history.monthAfter")} onClick={() => setMonth(monthOf(month, 1))}><Sign name="right" /></button></header>
      <div className="hist-days" role="group" onKeyDown={onDays}>
        {cells.slice(0, 7).map(day => <span key={day} aria-hidden="true">{new Date(day).toLocaleDateString(lang, { weekday: "narrow" })}</span>)}
        {cells.map(day => <button type="button" key={day} data-day={day} data-out={monthOf(day) !== month || undefined} data-in={day >= start && day <= end || undefined} data-end={day === start || day === end || undefined}
          tabIndex={day === stop ? 0 : -1} disabled={off(day)} aria-current={day === today ? "date" : undefined} aria-pressed={day >= start && day <= end} onClick={() => pick(day)}
          aria-label={full.format(day) + (hits.has(dateKey(day)) ? ", " + t("monitoring.history.dayWith") : "")}>{new Date(day).getDate()}{hits.has(dateKey(day)) && <i aria-hidden="true" />}</button>)}
      </div>
      <p className="hist-dots"><i aria-hidden="true" />{t(Object.keys(conditions).length ? "monitoring.history.daysFound" : "monitoring.history.daysWith")}</p>
      <label><span>{t("monitoring.history.start")}</span><b>{short.format(start)}</b>{time(a, setA, t("monitoring.history.startTime"), "00:00")}</label>
      <label><span>{t("monitoring.history.end")}</span><b>{half ? t("monitoring.history.pickEnd") : short.format(end)}</b>{time(b, setB, t("monitoring.history.endTime"), "23:59")}</label>
      <button type="submit" className="mon-btn mon-go" disabled={!asked}>{t("monitoring.history.apply")}</button>
    </form>
  </div>;
}
