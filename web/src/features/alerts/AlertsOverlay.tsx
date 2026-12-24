import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { ApiAlert } from "@/lib/data-source/api";
import { ReadNotice } from "@/components/ReadNotice";
import { useDorack } from "@/lib/data-source/DorackData";
import type { BellNotice } from "@/lib/data-source/summary-keys";
import { timeLeft } from "@/lib/tls-time";
import { program } from "@/features/lab/node-detail-schema";
import { customId } from "../../../../api/src/lib/custom-software";

type Tone = "err" | "warn" | "ok" | "muted";
type Incident = ApiAlert & { active: boolean; paused: boolean; target: string | null };
type Item = { id: string; at: number; tone: Tone; title: string; detail: string; tls?: boolean; pick?: () => void };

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
      <path d={tone === "ok" ? "m6.7 10 2.2 2.2 4.6-4.8" : tone === "err" ? "M10 6v4.7M10 14v.1" : "M10 5.7V10l3 2"} />
    </>}
  </svg>;
}

export function AlertsOverlay({ notice, failed, checking, retry, onPick, onSettings, onClose }: {
  checking: boolean; retry: () => void;
  notice?: BellNotice | null; failed: boolean; onPick: (id: string) => void;
  onSettings: () => void; onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { ALERTS, NODES, alertsRead } = useDorack();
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

  const groups: Record<"open" | "paused" | "history", Item[]> = { open: [], paused: [], history: [] };
  for (const a of ALERTS as Incident[]) {
    const node = a.target ? NODES[a.target] : undefined;
    const key = a.checkKey ?? "";
    const aspect = key === "infra" ? t("nd.aspectInfra") :
      customId(key) ? a.detail || program(node, key)?.name || t("sw.custom") : program(node, key)?.name ?? key;
    const group = a.active ? "open" : a.paused ? "paused" : "history";
    const kind = a.paused ? "paused" : a.eventKind;
    const title = kind ? t("alerts.event", { aspect, event: t("alerts." + kind) }) : a.title;
    const target = node?.name || (a.nodeId && !NODES[a.nodeId] && a.nodeId) || t("alerts.deleted");
    groups[group].push({ id: a.id, at: Date.parse(a.createdAt), title,
      detail: kind ? target : [a.detail, a.nodeId && target].filter(Boolean).join(" · "),
      tone: a.closedAt || a.paused || kind === "ended" ? "muted" : a.severity,
      pick: a.target ? () => onPick(a.target!) : undefined });
  }

  if (notice) {
    const { kind, at, remaining, paused } = notice;
    const left = remaining !== null ? timeLeft(remaining, t) : "";
    const detail = kind === "replacement" ? t("tls.usingPrevious") + " · " + left
      : kind === "expiring" ? left : kind === "recovered" ? "" : t("tls.readsBlocked");
    const group = kind === "recovered" ? "history" : "open";
    groups[group].push({ id: "tls", tls: true, at, tone: noticeSeverity(notice), pick: onSettings,
      title: t("tls." + kind), detail: [detail, paused && t("tls.stillPaused")].filter(Boolean).join(" · ") });
  }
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
      const buttons = e.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled");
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
      {!alertsRead.failed && !alertsRead.pending && !ALERTS.length && !notice && !failed && !checking && <p className="alert-empty">{t("alerts.empty")}</p>}
      {(["open", "paused", "history"] as const).map(group => groups[group].length > 0 &&
        <section key={group} data-alert-group={group}>
          <h3>{t("alerts." + group)}{group !== "history" && <span>{groups[group].length}</span>}</h3>
          {groups[group].map(row => {
            const when = new Date(row.at);
            const time = when.toLocaleTimeString(i18n.language, { hourCycle: "h23", hour: "2-digit", minute: "2-digit" });
            return <button key={row.id} className="alert-row" disabled={!row.pick} onClick={row.pick}
              data-testid={row.tls ? "tls-notice" : undefined}>
              <Signal tone={row.tone} />
              <span className="alert-content"><span className="alert-title">{row.title}</span>
                {row.detail && <span className="alert-detail">{row.detail}</span>}
                {row.tls && <span className="alert-route">{t("tls.settings")} <span aria-hidden="true">›</span></span>}
              </span>
              <time className="alert-age" dateTime={when.toISOString()} title={when.toLocaleString(i18n.language)}>
                {when.toDateString() !== today && <span>{when.toDateString() === yesterday ? yesterdayLabel :
                  when.toLocaleDateString(i18n.language, { month: "numeric", day: "numeric" })}</span>}
                {time}
              </time>
            </button>;
          })}
        </section>)}
    </div>
  </div>;
}
