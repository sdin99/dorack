import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ChannelView, Job, Notifications } from "@/lib/data-source/api";
import { ReadNotice } from "@/components/ReadNotice";
import { useDorack } from "@/lib/data-source/DorackData";
import type { BellNotice } from "@/lib/data-source/summary-keys";
import { timeLeft } from "@/lib/tls-time";
import { checkMessage } from "@/lib/check-message";
import { channelError, messengerName } from "@/lib/channel-error";
import type { secretEnds } from "@/lib/mail-services";
import { useJobText } from "@/features/jobs/text";
import { program } from "@/features/lab/node-detail-schema";
import { aiRequests, type AiChange, type AiNews } from "@/features/ai-changes/data";
import { dockerDown } from "../../../../api/src/agents/policy";
import { customId } from "../../../../api/src/lib/custom-software";
import { groupPast, type Past } from "./past";

type Tone = "err" | "warn" | "ok" | "info" | "muted";
type Incident = Past & { active: boolean; paused: boolean };
type Item = { id: string; at: number; tone: Tone; title: string; detail?: string; route?: string; testId?: string; pick?: () => void; href?: string;
  others?: { id: string; name: string; pick?: () => void }[]; together?: "together" | "backTogether" };

export function noticeSeverity(notice?: BellNotice | null): Tone {
  switch (notice?.kind) {
    case undefined: return "muted";
    case "replacement": case "expiring": return "warn";
    case "recovered": return "ok";
    default: return "err";
  }
}

function Signal({ tone }: { tone: Tone }) {
  return <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor"
    strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
    className={"alert-signal alert-signal--" + tone}>
    {tone === "warn" ? <path d="M8.5 3.6a1.74 1.74 0 0 1 3 0l6.5 11.2a1.7 1.7 0 0 1-1.5 2.5h-13A1.7 1.7 0 0 1 2 14.8ZM10 7.7v3.6M10 14.2v.1" /> : <>
      <circle cx="10" cy="10" r="7.7" />
      <path d={tone === "ok" ? "m6.7 10 2.2 2.2 4.6-4.8" : tone === "err" ? "M10 6v4.7M10 14v.1" : tone === "info" ? "M10 9.4V14M10 6.1v.1" : "M10 5.7V10l3 2"} />
    </>}
  </svg>;
}

export function AlertsOverlay({ jobs, onJob, notice, channels, mailEnds, version, onVersion, ai, failed, checking, retry, onPick, onSettings, onChannels, onRequest, onChanges, onClose }: {
  ai?: { open: AiChange[]; news: AiNews[] }; onRequest: (key: string) => void; onChanges: (connection: string) => void;
  /** Those that went wrong. */
  jobs: Job[]; onJob: (job: Job) => void; checking: boolean; retry: () => void;
  notice?: BellNotice | null; failed: boolean; onPick: (id: string) => void;
  channels: ChannelView[]; mailEnds: ReturnType<typeof secretEnds>; version?: Notifications["version"]; onVersion: () => void; onSettings: () => void; onChannels: () => void; onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { ALERTS, OUTAGES, NODES, EDGES, alertsRead } = useDorack();
  const { trouble } = useJobText();
  const [unfolded, setUnfolded] = useState<string[]>([]);
  const panel = useRef<HTMLDivElement>(null);
  const focusClose = () => panel.current?.querySelector<HTMLButtonElement>("header button")?.focus();
  useEffect(focusClose, []);
  // Retrying removes the action on success. Keep Escape and Tab inside the panel.
  function refresh(request: () => void) {
    focusClose();
    request();
  }
  useEffect(() => {
    function outside(e: PointerEvent) {
      if (e.target instanceof Element && !panel.current?.contains(e.target) && !e.target.closest("#alert-bell")) onClose();
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [onClose]);

  // A node, or a program on it. The log keeps the name a custom program had.
  function nameOf(id: string | null | undefined, key: string, kept?: string | null) {
    const node = id ? NODES[id] : undefined;
    const app = key === "infra" ? "" : customId(key) ? kept || program(node, key)?.name || t("sw.custom") : program(node, key)?.name ?? key;
    return [node?.name || t("alerts.deleted"), app].filter(Boolean).join(" · ");
  }

  const groups: Record<"open" | "ai" | "paused" | "info" | "history", Item[]> = { open: [], ai: [], paused: [], info: [], history: [] };
  for (const { cause, others } of OUTAGES) {
    const { nodeId, checkKey, row } = cause, observed = NODES[nodeId].meta?.observed;
    const reading = checkKey === "infra" ? observed?.health : observed?.software?.[checkKey]?.health;
    groups.open.push({ id: nodeId + "/" + checkKey, at: cause.since, tone: "err", pick: () => onPick(nodeId),
      title: t("alerts.row.opened", { target: nameOf(nodeId, checkKey, row?.detail) }),
      detail: checkMessage(t, row ? reading?.message : dockerDown.message),
      others: others.map(a => ({ id: a.id, name: nameOf(a.nodeId, a.checkKey, a.detail), pick: () => onPick(a.nodeId) })) });
  }
  function rowOf(a: Incident): Item {
    const kind = a.paused ? "paused" : a.eventKind, gone = a.nodeId && !NODES[a.nodeId] ? a.nodeId : null;
    return { id: a.id, at: Date.parse(a.createdAt),
      title: kind ? t("alerts.row." + kind, { target: nameOf(a.target, a.checkKey ?? "", a.detail) }) : a.title,
      detail: kind ? gone ?? undefined : [a.detail, a.nodeId && (a.target ? NODES[a.target].name : gone ?? t("alerts.deleted"))].filter(Boolean).join(" · "),
      tone: a.closedAt || a.paused || kind === "ended" ? "muted" : a.severity,
      pick: a.target ? () => onPick(a.target!) : undefined };
  }
  const past: Incident[] = [];
  for (const a of ALERTS as Incident[]) {
    if (a.active && a.eventKind) continue;
    const group = a.active ? "open" : a.paused ? "paused" : "history";
    if (group === "history") past.push(a); else groups[group].push(rowOf(a));
  }
  for (const { id, kind, own, others, docker } of groupPast(past, NODES, EDGES)) {
    const host = docker && Object.values(NODES).find(node => node.uid === docker);
    groups.history.push({ ...rowOf(own), ...(docker && { title: t("alerts.row." + kind, { target: nameOf(host?.id, "docker") }), pick: host && (() => onPick(host.id)) }), id, together: kind === "recovered" ? "backTogether" : "together",
      others: others.map(a => ({ id: a.id, name: a.target ? nameOf(a.target, a.checkKey ?? "", a.detail) : a.nodeId ?? t("alerts.deleted"), pick: a.target ? () => onPick(a.target!) : undefined })) });
  }

  for (const job of jobs) groups.open.push({ id: "job/" + job.id, testId: "job-notice", at: job.troubleSince!, tone: job.state === "failed" ? "err" : "warn", pick: () => onJob(job),
    title: [job.nodeName, t(`monitoring.what.${job.state === "failed" ? "jobFailed" : "jobMissed"}Of`, { job: job.name })].join(" · "), detail: trouble(job) });

  if (notice) {
    const { kind, at, remaining, paused } = notice;
    const left = remaining !== null ? timeLeft(remaining, t) : "";
    const detail = kind === "replacement" ? t("tls.usingPrevious") + " · " + left
      : kind === "expiring" ? left : kind === "recovered" ? "" : t("tls.readsBlocked");
    const group = kind === "recovered" ? "history" : "open";
    groups[group].push({ id: "tls", testId: "tls-notice", route: t("tls.settings"), at, tone: noticeSeverity(notice), pick: onSettings,
      title: t("tls." + kind), detail: [detail, paused && t("tls.stillPaused")].filter(Boolean).join(" · ") });
  }
  // People may count on these messages, so say here that none arrive.
  for (const { id, kind, name, failing } of channels) if (failing) groups.open.push({ id, testId: "channel-notice", route: t("notify.settings"), tone: "warn",
    at: Date.parse(failing.since), pick: onChannels, title: t("notify.failing", { name }), detail: t(channelError(failing.error, kind), { app: messengerName(t, kind) }) });
  if (mailEnds) groups.open.push({ id: "mail-secret", testId: "mail-notice", route: t("notify.settings"), tone: "warn", at: mailEnds.since, pick: onChannels,
    title: t(mailEnds.over ? "notify.m365.over" : "notify.m365.soon"),
    detail: t(mailEnds.over ? "notify.m365.overHint" : "notify.m365.soonHint", { date: mailEnds.date.toLocaleDateString(i18n.language, { dateStyle: "medium" }) }) });
  if (version?.newer) groups.info.push({ id: "version", testId: "version-notice", tone: "info", at: Date.parse(version.newer.publishedAt), route: t("alerts.changes"),
    pick: onVersion, title: t("alerts.newVersion", { version: version.newer.version }), detail: t("alerts.ownVersion", { version: version.own }) });
  const appName = (app: string) => app === "Local MCP" ? t("ai.local") : app, some = (names: string[]) => names.slice(0, 3).join(", ") + (names.length > 3 ? " +" + (names.length - 3) : "");
  for (const { key, type, app, at, items } of aiRequests(ai?.open)) {
    const deletes = items.every(item => item.kind === "delete"), names = some(items.map(item => item.name));
    groups.ai.push({ id: key, testId: "ai-request", tone: "muted", at, pick: () => onRequest(key), title: t("aiNodes.bell." + (type === "change" && deletes ? "delete" : type), { count: items.length }),
      detail: type === "install" ? names : appName(app) + " · " + names, route: t(type === "install" ? "aiNodes.bell.goOn" : "aiNodes.bell.look") });
  }
  for (const { id, connection, app, kind, at, names } of ai?.news ?? []) groups.info.push({ id, testId: "ai-news", tone: "info", at: Date.parse(at), pick: () => onChanges(connection),
    title: t("aiNodes.bell.did_" + kind, { count: names.length }), detail: appName(app) + " · " + some(names), route: t("aiNodes.bell.changes") });
  groups.info.sort((a, b) => b.at - a.at);
  // Keep failures above warnings even when the last certificate check is newer.
  groups.open.sort((a, b) => Number(b.tone === "err") - Number(a.tone === "err") || b.at - a.at);
  groups.history.sort((a, b) => b.at - a.at);

  const now = new Date();
  const today = now.toDateString();
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1).toDateString();
  const yesterdayLabel = new Intl.RelativeTimeFormat(i18n.language, { numeric: "auto" }).format(-1, "day");
  return <div className="fs-overlay fs-overlay--alerts" ref={panel} role="dialog" aria-labelledby="alerts-title"
    onKeyDown={e => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); }
      if (e.key !== "Tab") return;
      const buttons = e.currentTarget.querySelectorAll<HTMLElement>("button:enabled, a[href]");
      const first = buttons[0], last = buttons[buttons.length - 1];
      if (e.target === (e.shiftKey ? first : last)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    }}>
    <header className="fs-head">
      <div id="alerts-title" className="fs-title">{t("alerts.title")}</div>
      <button className="fs-back" onClick={onClose} aria-label={t("action.close")}>
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="m4 4 10 10M4 14 14 4" stroke="currentColor" strokeWidth="1.5"/></svg>
      </button>
    </header>
    <div className="fs-body alerts-list">
      <ReadNotice state={{ ...alertsRead, retry: () => refresh(alertsRead.retry) }} source="alerts" />
      {failed && <div className="read-notice" role="alert">{t("tls.unknown")}
        <button disabled={checking} onClick={() => refresh(retry)}>{t("readState.retry")}</button>
      </div>}
      {!alertsRead.failed && !alertsRead.pending && !ALERTS.length && !jobs.length && !notice && !channels.length && !mailEnds && !version?.newer && !groups.ai.length && !ai?.news.length && !failed && !checking && <p className="alert-empty">{t("alerts.empty")}</p>}
      {(["open", "ai", "paused", "info", "history"] as const).map(group => groups[group].length > 0 &&
        <section key={group} data-alert-group={group}>
          <h3>{t("alerts." + group)}{group !== "history" && group !== "info" && <span>{groups[group].length}</span>}</h3>
          {groups[group].map(row => {
            const when = new Date(row.at);
            const time = when.toLocaleTimeString(i18n.language, { hourCycle: "h23", hour: "2-digit", minute: "2-digit" });
            const open = unfolded.includes(row.id);
            const content = <>
              <Signal tone={row.tone} />
              <span className="alert-content"><span className="alert-title">{row.title}</span>
                {row.detail && <span className="alert-detail">{row.detail}</span>}
                {row.route && <span className="alert-route">{row.route} <span aria-hidden="true">{row.href ? "↗" : "›"}</span></span>}
              </span>
              <time className="alert-age" dateTime={when.toISOString()} title={when.toLocaleString(i18n.language)}>
                {when.toDateString() !== today && <span>{when.toDateString() === yesterday ? yesterdayLabel :
                  when.toLocaleDateString(i18n.language, { month: "numeric", day: "numeric" })}</span>}
                {time}
              </time>
            </>;
            return <div key={row.id} className="alert-item">
              {row.href ? <a className="alert-row" href={row.href} target="_blank" rel="noopener noreferrer" data-testid={row.testId}>{content}</a>
                : <button className="alert-row" disabled={!row.pick} onClick={row.pick} data-testid={row.testId}>{content}</button>}
              {!!row.others?.length && <div className="alert-others">
                <button aria-expanded={open} onClick={() => setUnfolded(open ? unfolded.filter(id => id !== row.id) : [...unfolded, row.id])}>
                  {t("alerts." + (row.together ?? "together"), { count: row.others.length })}
                  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="m2.5 4.5 3.5 3.5 3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
                </button>
                {open && <ul>{row.others.map(other => <li key={other.id}><button disabled={!other.pick} onClick={other.pick}>{other.name}</button></li>)}</ul>}
              </div>}
            </div>;
          })}
        </section>)}
    </div>
  </div>;
}
