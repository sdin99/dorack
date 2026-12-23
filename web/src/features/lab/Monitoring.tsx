import { useMemo, useState } from "react";
import { useNow } from "@/lib/use-now";
import { checkMessage } from "@/lib/check-message";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";
import { Dropdown } from "@/components/Dropdown";
import { NodeIcon } from "@/components/icons/NodeIcon";
import { useSorack } from "@/lib/data-source/SorackData";
import type { CurrentState } from "@/lib/data-source/api";
import { CardIcon } from "./CardGallery";
import { canonicalType, program, softwareIds } from "./node-detail-schema";
import type { SoftwareNode } from "./software-settings";
import { CheckSettings } from "./CheckSettings";
import { serviceType } from "../../../../api/src/lib/service-software";
import "./Monitoring.css";

type Props = { node: SoftwareNode; onOpen: (id: string) => void };
// Live-ticking age label. Isolated so only this span re-renders each second,
// not the whole detail panel.
export function HealthAge({ iso }: { iso: string }) {
  const { i18n } = useTranslation();
  const fmt = useMemo(() => new Intl.RelativeTimeFormat(i18n.language, { style: "narrow", numeric: "auto" }), [i18n.language]);
  const seconds = Math.floor((useNow() - Date.parse(iso)) / 1000);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  const [size, unit]: [number, Intl.RelativeTimeFormatUnit] = seconds >= 86400 ? [86400, "day"] : seconds >= 3600 ? [3600, "hour"]
    : seconds >= 60 ? [60, "minute"] : [1, "second"];
  return <time dateTime={iso} title={new Date(iso).toLocaleString(i18n.language)}>{fmt.format(-Math.floor(seconds / size), unit)}</time>;
}

const order: CurrentState[] = ["err", "warn", "unknown", "maintenance", "ok", "unmonitored"];

// Use the server's current judgement. A historical sample can describe a
// previous endpoint, a paused collector, or a check whose result has expired.
export function checkInfo(node: SoftwareNode, id: string) {
  const infra = id === "infra";
  const check = node.currentHealth?.checks[id];
  const probe = infra ? node.meta.probe : node.meta.softwareProbes?.[id];
  const reading = infra ? node.meta.observed?.health : node.meta.observed?.software?.[id]?.health;
  const reason = !(probe || check) ? "unmonitored" : node.meta.maintenance ? "maintenance" : check?.reason ?? "pending";
  const status = reason === "result" ? check!.status :
    reason === "unmonitored" || reason === "maintenance" ? reason : "unknown";
  const name = infra ? node.name : program(node, id)?.name ?? id;
  return { id, infra, name, probe, check, reading, reason, status };
}

export function useCheckEditor(node: SoftwareNode | undefined) {
  const location = useLocation();
  const navigate = useNavigate();
  const target = location.state?.monitorTarget;
  const open = (id: string) => navigate(location.pathname + location.search + location.hash, {
    state: { ...location.state, monitorTarget: { node: node?.uid ?? node?.id, id } },
  });
  const dialog = node && target?.node === (node.uid ?? node.id) && typeof target.id === "string"
    ? <CheckSettings key={target.id} node={node} target={checkInfo(node, target.id)} /> : null;
  return { open, dialog };
}

export type Target = ReturnType<typeof checkInfo>;

function TargetRow({ node, target, onOpen }: Props & { target: Target }) {
  const { t } = useTranslation();
  const { id, infra, name, probe, reading, status, reason } = target;
  const method = probe?.type === "system" ? t("monitor.system") : probe?.type === "postgresql"
    ? "PostgreSQL" : probe?.type?.toUpperCase();
  const port = probe?.type === "tcp" && probe.port ? " " + probe.port : "";
  const live = reason === "result";
  const message = checkMessage(t, reading?.message);
  const detail = !live ? null : status !== "ok" && message ? message :
    reading?.latencyMs != null ? reading.latencyMs + " ms" : message;
  return <button type="button" className="node-monitor-row" data-state={status} data-check={id}
    aria-haspopup="dialog" onClick={() => onOpen(id)}>
    {infra ? <NodeIcon node={node} size={25} /> :
      <CardIcon mode="software" softwareNode={node} id={id} size={24} />}
    <span className="node-monitor-name">
      <strong>{name}</strong>
      <span>{probe ? [method + port, detail].filter(Boolean).join(" · ") : t("monitor.add")}</span>
    </span>
    <span className="node-monitor-state">{t(live || status === "unmonitored" ? "status." + status : "health." + reason)}</span>
    <span className="node-monitor-arrow" aria-hidden="true">›</span>
  </button>;
}

export function Monitoring({ node, onOpen }: Props) {
  const { t } = useTranslation();
  const { collector, updateNode } = useSorack();
  const [confirm, setConfirm] = useState(false);
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const busy = state === "busy";
  const maintenance = !!node.meta.maintenance;
  const infra = checkInfo(node, "infra");
  const ids = [...new Set([...softwareIds(node), ...Object.keys(node.meta.softwareProbes ?? {}),
    ...Object.keys(node.currentHealth?.checks ?? {})])];
  const software = ids.filter(id => id !== "infra").map(id => checkInfo(node, id));
  const all = [infra, ...software];
  const watched = all.filter(row => row.status !== "unmonitored");
  const primary = node.currentHealth?.primary ?? node.meta.statusPrimary ?? watched[0]?.id;
  const last = Math.max(...watched.map(row => Date.parse(row.reading?.lastCheckedAt ?? ""))
    .filter(time => Number.isFinite(time) && time <= Date.now()));
  const periods = new Set(watched.map(row => row.check?.periodMs ?? collector?.intervalMs));
  const [period] = periods;
  async function apply(meta: Record<string, unknown>) {
    if (busy) return;
    setState("busy");
    try {
      await updateNode(node.id, { meta });
      setConfirm(false);
      setState("idle");
    } catch { setState("failed"); }
  }
  return <div className="node-monitor">
    <div className="node-monitor-counts">
      {order.map(status => {
        const count = all.filter(item => item.status === status).length;
        return count > 0 && <span key={status} data-state={status}>
          <span className="node-monitor-dot" />{t("status." + status)} <b>{count}</b>
        </span>;
      })}
    </div>
    <section>
      <header><h3>{t("infraChange.names." + canonicalType(node.type), { defaultValue: t("nd.aspectInfra") })}</h3>
        <button type="button" aria-expanded={confirm} disabled={busy}
          onClick={() => setConfirm(!confirm)}>{t(maintenance ? "monitor.resume" : "monitor.pause")}</button>
      </header>
      {confirm && <div className="node-monitor-confirm">
        <p>{t(maintenance ? "monitor.resumeHint" : "monitor.pauseHint")}</p>
        <div><button className="nf-btn" disabled={busy} onClick={() => setConfirm(false)}>{t("action.cancel")}</button>
          <button className="nf-btn nf-btn--primary" disabled={busy}
            onClick={() => apply({ maintenance: maintenance ? null : { since: new Date().toISOString() } })}>
            {t(maintenance ? "monitor.resume" : "monitor.startPause")}
          </button></div>
      </div>}
      {state === "failed" && <p className="node-monitor-error" role="alert">{t("sw.failed")}</p>}
      {maintenance || collector?.enabled === false ? <p>{t(maintenance ? "sw.maintenance" : "sw.paused")}</p> : null}
      <TargetRow node={node} target={infra} onOpen={onOpen} />
    </section>
    {software.length > 0 && <section>
      <header><h3>{t("health.summary", { count: software.length })}</h3>
        <span>{t("monitor.coverage", { n: software.filter(s => s.status !== "unmonitored").length, total: software.length })}</span>
      </header>
      {software.sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status)).map(item =>
        <TargetRow key={item.id} node={node} target={item} onOpen={onOpen} />)}
    </section>}
    {!!watched.length && <div className="node-monitor-meta">
      {Number.isFinite(last) && <span>{t("monitor.last")} <HealthAge iso={new Date(last).toISOString()} /></span>}
      {periods.size > 1 ? <span>{t("monitor.varies")}</span> : !!period &&
        <span>{t("sw.interval")} {t("sw.seconds", { count: period / 1000 })}</span>}
    </div>}
    {watched.length > 1 && <div className="node-monitor-primary">
      <span>{t("monitor.primary")}</span>
      <Dropdown ariaLabel={t("monitor.primary")} value={primary} disabled={busy}
        options={watched.map(item => ({ value: item.id, label: item.infra
          ? t(serviceType(node.type) ? "sw.baseCheck" : "nd.aspectInfra") : item.name }))}
        onChange={statusPrimary => { if (statusPrimary !== primary) void apply({ statusPrimary }); }} />
    </div>}
  </div>;
}
