import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { GuideLink } from "@/components/GuideLink";
import { NodeIcon } from "@/components/icons/NodeIcon";
import { canonicalType } from "@/features/lab/node-detail-schema";
import type { SoftwareNode } from "@/features/lab/software-settings";
import { DismissOnBack } from "@/lib/DismissOnBack";
import { addJob, changeJob, JOB_FAULTS, removeJob, renewJobKey, WriteError, type Job, type JobFault, type JobInput, type JobList } from "@/lib/data-source/api";
import { changed, draftOf, inputOf, jobsKey, signalOf, type Draft } from "./data";
import { JobDetail } from "./JobDetail";
import { JobForm } from "./JobForm";
import { JobSignal } from "./JobSignal";
import { toneOf, useJobText } from "./text";
import "../lab/Monitoring.css";
import "./Jobs.css";

/** The key is only kept here, so it is gone with the window. */
type View = { name: "detail" | "form" } | { name: "signal"; secret: string; before: string };
type Asking = "leave" | "back" | "renew" | "remove";
const faultOf = (error: unknown): JobFault => error instanceof WriteError && JOB_FAULTS.find(one => one === error.code) || "failed";

/** One job of a node: how it stands, its settings, and how it sends its signal. Without a job it adds one. */
export function JobPanel({ node, job, onLeave, onMade }: { node: SoftwareNode; job?: Job; onLeave: () => void; onMade: (id: string) => void }) {
  const { t } = useTranslation(), text = useJobText(), cache = useQueryClient(), title = useId(), form = useId();
  const [view, setView] = useState<View>({ name: job ? "detail" : "form" }), [initial, setInitial] = useState(() => draftOf(job)), [draft, setDraft] = useState(initial), [fresh, setFresh] = useState(!job);
  const [asking, setAsking] = useState<Asking | null>(null), [busy, setBusy] = useState(false), [fault, setFault] = useState<JobFault | null>(null), [leaving, setLeaving] = useState(false);
  // What the job was when somebody began to change it. Another person may be faster.
  const seen = useRef<JobInput>(undefined);
  const dialog = useRef<HTMLDialogElement>(null), outside = useRef(false), unsaved = view.name === "form" && JSON.stringify(draft) !== JSON.stringify(initial);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  useLayoutEffect(() => { dialog.current?.querySelector<HTMLElement>(asking ? ".check-settings-keep" : ".check-settings-back")?.focus({ preventScroll: true }); }, [asking, view.name]);
  const leave = useRef(onLeave);
  leave.current = onLeave;
  // Once only. Every step back counts.
  useEffect(() => { if (leaving) leave.current(); }, [leaving]);

  function close() {
    if (busy) return;
    if (asking) setAsking(null); else if (unsaved) setAsking("leave"); else setLeaving(true);
  }
  // From the settings and from the address it goes back to the job.
  function back() {
    if (busy) return;
    if (asking) setAsking(null); else if (view.name === "detail" || fresh) close(); else if (unsaved) setAsking("back"); else detail();
  }
  function detail() { setView({ name: "detail" }); setAsking(null); setFault(null); }
  function edit(patch: Partial<Draft>) { setFault(null); setDraft(changed(draft, patch)); }
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setFault(null);
    try { await action(); } catch (error) { setFault(faultOf(error)); setAsking(null); } finally { setBusy(false); }
  }
  const save = () => {
    const input = inputOf(draft);
    if (!input.name) { setFault("name"); return; }
    void run(async () => {
      if (job) {
        await changeJob(job.id, { ...input, was: seen.current });
        await cache.invalidateQueries({ queryKey: jobsKey });
        return detail();
      }
      const { id, key } = await addJob({ nodeId: node.id, ...input });
      const made: Job = { id, nodeUid: node.uid!, nodeId: node.id, nodeName: node.name, ...input, state: "waiting", at: null, code: null, took: null, dueAt: null, doneAt: null, nextAt: null, troubleSince: null };
      cache.setQueryData<JobList>(jobsKey, old => old && { ...old, jobs: [...old.jobs.filter(one => one.id !== id), made] });
      void cache.invalidateQueries({ queryKey: jobsKey });
      setView({ name: "signal", secret: key, before: signalOf(made) });
      onMade(id);
    });
  };
  const renew = () => run(async () => {
    const { key } = await renewJobKey(job!.id);
    setAsking(null);
    setFresh(false);
    setView({ name: "signal", secret: key, before: signalOf(job!) });
  });
  const remove = () => run(async () => {
    await removeJob(job!.id);
    void cache.invalidateQueries({ queryKey: jobsKey });
    setLeaving(true);
  });
  const pause = () => run(async () => {
    await changeJob(job!.id, { paused: job!.state !== "paused" });
    await cache.invalidateQueries({ queryKey: jobsKey });
  });

  const name = job?.name ?? draft.name, type = canonicalType(node.type), sub = job && view.name !== "form" ? [node.name, text.schedule(job.schedule)].join(" · ") : t("infraChange.names." + type, { defaultValue: t("nd.aspectInfra") });
  const heading = view.name === "signal" ? "jobs.signal.title" : view.name === "detail" ? "jobs.title" : job ? "jobs.edit" : "jobs.addTitle", act = asking === "renew" ? renew : asking === "remove" ? remove : asking === "back" ? detail : () => setLeaving(true);
  return <dialog className="check-settings" ref={dialog} aria-labelledby={title} aria-modal="true" role="dialog" data-testid="job-panel"
    onCancel={event => { event.preventDefault(); close(); }}
    onPointerDown={event => { outside.current = event.target === event.currentTarget; }}
    onPointerCancel={() => { outside.current = false; }}
    onClick={event => { if (outside.current && event.target === event.currentTarget) close(); outside.current = false; }}>
    {!leaving && (unsaved || asking || busy || view.name !== "detail" && !fresh) && <DismissOnBack dismiss={back} unsaved={unsaved || busy} />}
    <div className="check-settings-panel">
      <header>
        <button className="check-settings-back" aria-label={t("action.back")} onClick={back} disabled={busy}>←</button>
        <h2 id={title}>{t(heading)}</h2><GuideLink page="jobs/" />
        <button aria-label={t("action.close")} onClick={close} disabled={busy}>×</button>
      </header>
      <div className="check-settings-body" inert={busy}>
        <div className="check-settings-target" data-state={job && view.name !== "form" ? toneOf(job.state) : undefined}><NodeIcon node={node} size={30} />
          <span className="node-monitor-name"><strong>{job && view.name !== "form" ? name : node.name}</strong><span>{sub}</span></span>
          {job && view.name !== "form" && <strong className="node-monitor-state">{text.state(job.state)}</strong>}</div>
        {asking && <section className="check-settings-warning"><h3>{t(`jobs.ask.${asking === "back" ? "leave" : asking}`, { name })}</h3><p>{t(`jobs.ask.${asking === "back" ? "leave" : asking}Hint`)}</p></section>}
        {view.name === "form" ? <div hidden={!!asking}><JobForm id={form} draft={draft} fault={fault} edit={edit} onSubmit={save} /></div>
          : !job || asking ? null : view.name === "signal" ? <JobSignal job={job} secret={view.secret} heard={signalOf(job) !== view.before} os={node.meta.manual?.os || node.meta.observed?.os} />
          : <><JobDetail job={job} busy={busy} onEdit={() => { const now = draftOf(job), { name, schedule, zone, grace } = job; seen.current = { name, schedule, zone, grace }; setInitial(now); setDraft(now); setFault(null); setView({ name: "form" }); }} onRenew={() => setAsking("renew")} onPause={pause} onRemove={() => setAsking("remove")} />
            {fault && <p role="alert" className="node-monitor-error">{t("jobs.fault." + fault)}</p>}</>}
      </div>
      <footer>{asking ? <><button type="button" className="nf-btn check-settings-keep" disabled={busy} onClick={() => setAsking(null)}>{t(asking === "renew" || asking === "remove" ? "action.cancel" : "nd.keepEditing")}</button>
        <button type="button" className="nf-btn nf-btn--danger" disabled={busy} onClick={act}>{t(asking === "renew" ? "jobs.renew" : asking === "remove" ? "jobs.remove" : "nd.discardTags")}</button></>
        : view.name === "form" ? <><button type="button" className="nf-btn check-settings-keep" disabled={busy} onClick={back}>{t("action.cancel")}</button>
          <button type="submit" form={form} className="nf-btn nf-btn--primary" disabled={busy || !!job && !unsaved}>{t(busy ? "action.saving" : job ? "action.save" : "jobs.saveNew")}</button></>
        : <button type="button" className="nf-btn" onClick={view.name === "signal" && !fresh ? detail : close}>{t("action.close")}</button>}
      </footer>
    </div>
  </dialog>;
}
