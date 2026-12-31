import { useEffect, useId, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Dropdown } from "@/components/Dropdown";
import { checkJob, type JobFault } from "@/lib/data-source/api";
import { inputOf, gracesFor, myZone, SPANS, useJobs, type Draft } from "./data";
import { useJobText } from "./text";

const KINDS: Draft["every"][] = ["day", "week", "month", "span", "cron"], OTHER = "other";

/** What the server says about the time, once somebody stops typing. */
function useCheck(draft: Draft) {
  const { schedule, zone, grace } = inputOf(draft), now = JSON.stringify({ schedule, zone, grace }), [asked, setAsked] = useState(now);
  useEffect(() => { const wait = window.setTimeout(() => setAsked(now), 300); return () => window.clearTimeout(wait); }, [now]);
  const empty = draft.every === "cron" && !draft.line.trim();
  const { data } = useQuery({ queryKey: ["job-check", asked], queryFn: () => checkJob(JSON.parse(asked)), enabled: !empty, placeholderData: keepPreviousData, staleTime: 60_000 });
  return empty ? undefined : data;
}

export function JobForm({ id, draft, fault, edit, onSubmit }: { id: string; draft: Draft; fault: JobFault | null; edit: (patch: Partial<Draft>) => void; onSubmit: () => void }) {
  const { t } = useTranslation(), text = useJobText(), jobs = useJobs().data?.jobs ?? [], found = useCheck(draft), list = useId(), { every, zone } = draft;
  const [typing, setTyping] = useState(false), wrong = fault ?? found?.error ?? null;
  const zones = [...new Set([myZone(), ...jobs.map(job => job.zone), "UTC", ...(typing ? [] : [zone])])];
  const error = (...of: JobFault[]) => wrong && of.includes(wrong) && <small role="alert" className="job-wrong">{t("jobs.fault." + wrong)}</small>;
  const graces = [...new Set([...gracesFor(inputOf(draft).schedule), draft.grace])].sort((a, b) => a - b);
  const pick = (name: "every" | "day" | "date" | "gap", value: string, options: { value: string; label: string }[], choose: (value: string) => void) =>
    <div>{t("jobs.form." + name)}<Dropdown testId={"job-" + name} ariaLabel={t("jobs.form." + name)} value={value} options={options} onChange={choose} /></div>;
  return <form id={id} className="job-form" noValidate onSubmit={e => { e.preventDefault(); onSubmit(); }}>
    <label>{t("jobs.form.name")}<input className="nf-input" data-testid="job-name" value={draft.name} maxLength={100} autoComplete="off" placeholder={t("jobs.form.nameHint")} aria-invalid={wrong === "name"} onChange={e => edit({ name: e.target.value })} />{error("name")}</label>
    <div className="job-when">
      {pick("every", every, KINDS.map(value => ({ value, label: t("jobs.form.kinds." + value) })), value => edit({ every: value as Draft["every"] }))}
      {every === "week" && pick("day", String(draft.week), [1, 2, 3, 4, 5, 6, 0].map(day => ({ value: String(day), label: text.weekday(day) })), value => edit({ week: Number(value) }))}
      {every === "month" && pick("date", String(draft.month), [...Array.from({ length: 31 }, (_, i) => ({ value: String(i + 1), label: t("jobs.form.nth", { day: i + 1 }) })), { value: "last", label: t("jobs.form.last") }], value => edit({ month: value === "last" ? value : Number(value) }))}
      {every === "span" && pick("gap", String(draft.minutes), [...new Set([...SPANS, draft.minutes])].sort((a, b) => a - b).map(minutes => ({ value: String(minutes), label: text.length(minutes * 60_000) })), value => edit({ minutes: Number(value) }))}
      {every === "cron" ? <label>{t("jobs.form.line")}<input className="nf-input nf-input--mono" data-testid="job-line" value={draft.line} maxLength={100} autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="30 4 * * 1-5" aria-invalid={wrong === "schedule"} onChange={e => edit({ line: e.target.value })} /></label>
        : every !== "span" && <label>{t("jobs.form.at")}<input className="nf-input" type="time" data-testid="job-at" value={draft.at} aria-invalid={wrong === "schedule"} onChange={e => edit({ at: e.target.value })} /></label>}
      <small role="status">{every === "span" ? t("jobs.form.gapHint") : !wrong && found?.next.length ? t("jobs.form.next", { times: text.next(found.next, zone) }) : every === "cron" && !wrong ? t("jobs.form.lineHint") : null}</small>
      {error("schedule", "never", "often")}
    </div>
    {every !== "span" && <div>{t("jobs.form.zone")}
      <Dropdown testId="job-zone" ariaLabel={t("jobs.form.zone")} value={typing ? OTHER : zone} options={[...zones.map(value => ({ value, label: value })), { value: OTHER, label: t("jobs.form.other") }]}
        onChange={value => { setTyping(value === OTHER); edit({ zone: value === OTHER ? "" : value }); }} />
      {typing && <><input className="nf-input" data-testid="job-zone-name" list={list} value={zone} autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="Europe/Berlin" aria-label={t("jobs.form.zoneName")} aria-invalid={wrong === "zone"} onChange={e => edit({ zone: e.target.value })} />
        <datalist id={list}>{Intl.supportedValuesOf("timeZone").map(name => <option key={name} value={name} />)}</datalist></>}
      <small>{t("jobs.form.zoneHint")}</small>{(fault || zone) && error("zone")}</div>}
    <div>{t("jobs.form.grace")}
      <Dropdown testId="job-grace" ariaLabel={t("jobs.form.grace")} value={String(draft.grace)} options={graces.map(minutes => ({ value: String(minutes), label: text.grace(minutes) }))} onChange={value => edit({ grace: Number(value) })} />
      <small>{t("jobs.form.graceHint")}</small>{error("grace")}</div>
    {error("node", "nodeLimit", "limit", "missing", "changed", "failed")}
  </form>;
}
