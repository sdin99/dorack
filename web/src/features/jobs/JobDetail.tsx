import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/lib/auth/AuthProvider";
import { fetchJobRuns, type Job, type JobRun } from "@/lib/data-source/api";
import { capital } from "@/i18n/units";
import { jobsKey } from "./data";
import { toneOf, useJobText } from "./text";

const ROWS = 10;
/** When it was due. One by hand, or one that came before its time, has only the time it was heard. */
const timeOf = ({ dueAt, startedAt, endedAt }: JobRun) => dueAt !== null && !(endedAt !== null && endedAt < dueAt) ? dueAt : startedAt ?? endedAt!;

export function JobDetail({ job, busy, onEdit, onRenew, onPause, onRemove }: { job: Job; busy: boolean; onEdit: () => void; onRenew: () => void; onPause: () => void; onRemove: () => void }) {
  const { t, i18n } = useTranslation(), { canEdit } = useAuth(), text = useJobText(), [all, setAll] = useState(false), { state, at, code, dueAt, doneAt, nextAt, took } = job;
  // It changes with the job, so it is asked for again with that.
  const runs = useQuery({ queryKey: [...jobsKey, "runs", job.id], queryFn: () => fetchJobRuns(job.id) }), list = runs.data?.runs ?? [], shown = all ? list : list.slice(0, ROWS);
  const when = at === null ? "" : text.when(at);
  const said = state === "failed" ? t(code === null ? "jobs.now.asked" : "jobs.now.failed", { when, code }) : state === "missed" ? text.trouble(job) : state === "unknown" ? t("jobs.now.unknown", { when: text.when(dueAt ?? at!) })
    : state === "ok" ? t(took === null ? "jobs.now.ok" : "jobs.now.took", { when, time: text.length(took ?? 0) }) : t("jobs.now." + state, { when });
  const more = state !== "ok" && doneAt !== null ? t("jobs.lastDone", { when: text.when(doneAt) }) : "", hint = ["waiting", "unknown", "paused"].includes(state) ? t("jobs.hint." + state) : "";
  const facts = [["every", text.schedule(job.schedule) + (job.schedule.every === "span" ? "" : ` (${job.zone})`)], ["grace", text.grace(job.grace)], ["next", state !== "paused" && nextAt !== null && capital(i18n.language, text.next([nextAt], job.schedule.every === "span" ? null : job.zone))]].filter(([, value]) => value);
  return <>
    <div className="check-settings-reading" data-state={toneOf(state)} data-testid="job-now"><strong>{said}</strong>{hint && <p>{hint}</p>}{more && <p>{more}</p>}</div>
    <dl className="job-facts">{facts.map(([key, value]) => <div key={key as string}><dt>{t("jobs.form." + (key === "next" ? "nextRun" : key))}</dt><dd>{value}</dd></div>)}</dl>
    {canEdit && <div className="agent-actions job-acts">
      <button type="button" className="nf-btn" disabled={busy} onClick={onEdit}>{t("jobs.edit")}</button>
      <button type="button" className="nf-btn" disabled={busy} onClick={onRenew}>{t("jobs.renew")}</button>
      <button type="button" className="nf-btn" disabled={busy} onClick={onPause}>{t(state === "paused" ? "jobs.resume" : "jobs.pause")}</button>
      <button type="button" className="nf-btn agent-off" disabled={busy} onClick={onRemove}>{t("jobs.remove")}</button>
    </div>}
    {runs.isError ? <p role="alert" className="node-monitor-error">{t("jobs.runsFailed")} <button type="button" className="job-link" onClick={() => void runs.refetch()}>{t("readState.retry")}</button></p>
      : list.length > 0 && <section><h3>{t("jobs.runs")}</h3>
        <ul className="job-runs" data-testid="job-runs" data-took={list.some(run => run.startedAt !== null && run.endedAt !== null) || undefined}>{shown.map(run => <li key={run.id} data-state={toneOf(run.state)}><i className="job-dot" aria-hidden="true" />
          <span>{capital(i18n.language, text.when(timeOf(run)))}{run.dueAt === null && <small>{t("jobs.byHand")}</small>}</span>
          <em>{text.state(run.state)}{run.code ? <small>{text.code(run.code)}</small> : null}</em>
          {run.startedAt !== null && run.endedAt !== null && <span>{text.length(run.endedAt - run.startedAt)}</span>}</li>)}</ul>
        {shown.length < list.length && <button type="button" className="job-link" onClick={() => setAll(true)}>{t("monitoring.more", { count: list.length - shown.length })}</button>}
      </section>}
  </>;
}
