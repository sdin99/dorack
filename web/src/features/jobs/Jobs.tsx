import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "@/lib/auth/AuthProvider";
import type { SoftwareNode } from "@/features/lab/software-settings";
import type { Job } from "@/lib/data-source/api";
import { JobPanel } from "./JobPanel";
import { useJobs } from "./data";
import { toneOf, useJobText } from "./text";
import "./Jobs.css";

const NEW = "new", FEW = 40;
const RANK: Job["state"][] = ["failed", "missed", "unknown", "waiting", "running", "ok", "maintenance", "paused"], COUNTED: Job["state"][] = ["ok", "failed", "missed", "running", "waiting", "unknown", "maintenance", "paused"];
const inOrder = (jobs: Job[]) => [...jobs].sort((a, b) => RANK.indexOf(a.state) - RANK.indexOf(b.state) || a.name.localeCompare(b.name) || a.nodeName.localeCompare(b.nodeName));

/** Where one is shown. Closing it goes back to where that was asked for. */
export const jobPath = ({ nodeId, id }: Pick<Job, "nodeId" | "id">) => `/?node=${encodeURIComponent(nodeId)}&job=${id}`;
export const jobState = { jobFrom: true };

/** The address says which one is open, as a message links to it. */
export function useJobPanel(node: SoftwareNode | undefined) {
  const { canEdit } = useAuth();
  const location = useLocation(), navigate = useNavigate(), { data } = useJobs(), last = useRef<Job>(undefined), made = useRef("");
  const id = location.pathname === "/" ? new URLSearchParams(location.search).get("job") : null;
  const to = (job?: string) => {
    const search = new URLSearchParams(location.search);
    if (job) search.set("job", job); else search.delete("job");
    return `${location.pathname}?${search}${location.hash}`;
  };
  const open = (job?: string) => navigate(to(job ?? NEW), { state: { ...location.state, ...jobState } });
  // One that was deleted stays until its window is closed.
  last.current = id ? data?.jobs.find(job => job.id === id && job.nodeUid === node?.uid) ?? (last.current?.id === id ? last.current : undefined) : undefined;
  const panel = node && id && (last.current || canEdit && id === NEW) ? <JobPanel key={id === made.current ? NEW : id} node={node} job={last.current}
    onLeave={() => location.state?.jobFrom ? navigate(-1) : navigate(to(), { replace: true, state: location.state })}
    onMade={job => { made.current = job; navigate(to(job), { replace: true, state: location.state }); }} /> : null;
  return { open, panel };
}

/** The jobs of one node. */
export function Jobs({ node, onOpen }: { node: SoftwareNode; onOpen: (id?: string) => void }) {
  const { t } = useTranslation(), { canEdit } = useAuth(), text = useJobText(), { data, isError, refetch } = useJobs(), own = inOrder(data?.jobs.filter(job => job.nodeUid === node.uid) ?? []);
  return <section className="jobs" data-testid="jobs">
    <header><h3>{t("jobs.title")}</h3>{canEdit && <button type="button" aria-haspopup="dialog" onClick={() => onOpen()}>{t("jobs.add")}</button>}</header>
    {!data ? isError && <p role="alert" className="node-monitor-error">{t("jobs.failed")} <button type="button" className="job-link" onClick={() => void refetch()}>{t("readState.retry")}</button></p>
      : !own.length ? <p>{t("jobs.none")}</p> : !data.enabled && <p>{t("jobs.off")}</p>}
    {own.map(job => { const tone = toneOf(job.state); return <div key={job.id} className="node-monitor-line" data-state={tone}>
      <button type="button" className="node-monitor-row" data-state={tone} data-job={job.id} aria-haspopup="dialog" onClick={() => onOpen(job.id)}>
        <i className="job-dot" aria-hidden="true" />
        <span className="node-monitor-name"><strong>{job.name}</strong><span>{[text.schedule(job.schedule), text.brief(job)].filter(Boolean).join(" · ")}</span></span>
        <span className="node-monitor-state">{text.state(job.state)}</span><span className="node-monitor-arrow" aria-hidden="true">›</span>
      </button></div>; })}
  </section>;
}

/** Those of all nodes, below everything else that is checked. */
export function JobList({ onPick }: { onPick: (job: Job) => void }) {
  const { t } = useTranslation(), text = useJobText(), { data, isError, refetch } = useJobs(), jobs = inOrder(data?.jobs ?? []), few = jobs.length <= FEW, [open, setOpen] = useState(false);
  if (!data && isError) return <section className="mon-checks" data-testid="job-list"><header><h3>{t("jobs.title")}</h3><span className="mon-quiet" role="alert">{t("jobs.failed")}</span><button type="button" className="mon-link" onClick={() => void refetch()}>{t("readState.retry")}</button></header></section>;
  if (!jobs.length) return null;
  const counts = COUNTED.map(state => [state, jobs.filter(job => job.state === state).length] as const).filter(([, count]) => count);
  return <section className="mon-checks job-list" data-testid="job-list">
    <header><h3>{t("jobs.title")}</h3><span className="mon-quiet">{counts.map(([state, count]) => text.state(state) + " " + count).join(" · ")}</span>
      {!few && <button type="button" className="mon-link" aria-expanded={open} onClick={() => setOpen(!open)}>{t(open ? "monitoring.hideList" : "monitoring.showList")}</button>}</header>
    {(few || open) && <ul>{jobs.map(job => <li key={job.id}><button type="button" data-job={job.id} onClick={() => onPick(job)}>
      <i className="mon-dot" data-tone={toneOf(job.state)} aria-hidden="true" /><span>{job.name}<small> {job.nodeName}</small>{job.state === "ok" && <i className="mon-unseen">, {text.state("ok")}</i>}</span>
      <em>{job.state === "ok" && job.doneAt !== null ? text.when(job.doneAt) : text.state(job.state)}</em></button></li>)}</ul>}
  </section>;
}
