import { Fragment, useState, type ReactNode } from "react";
import { checkMessage } from "@/lib/check-message";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";
import { Dropdown } from "@/components/Dropdown";
import { NodeIcon } from "@/components/icons/NodeIcon";
import { useAuth } from "@/lib/auth/AuthProvider";
import { useDorack } from "@/lib/data-source/DorackData";
import type { CurrentState } from "@/lib/data-source/api";
import { Jobs } from "@/features/jobs/Jobs";
import { CardIcon } from "./CardGallery";
import { canonicalType, checkName, program, softwareIds } from "./node-detail-schema";
import type { SoftwareNode } from "./software-settings";
import { CheckSettings } from "./CheckSettings";
import { HealthAge } from "./HealthAge";
import { isAgentProbe, isContainerProbe, isReported } from "../../../../api/src/agents/policy";
import { serviceType } from "../../../../api/src/lib/service-software";
import { mcpInfo, transportNames } from "./mcp";
import "./Monitoring.css";

type Props = { node: SoftwareNode; onOpen?: (id: string) => void };
// How often an agent reports. Its stored reading is refreshed less often.
const AGENT_PERIOD_MS = 5000;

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
  const { canEdit } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const target = location.state?.monitorTarget;
  const open = (id: string) => navigate(location.pathname + location.search + location.hash, {
    state: { ...location.state, monitorTarget: { node: node?.uid ?? node?.id, id } },
  });
  const dialog = canEdit && node && target?.node === (node.uid ?? node.id) && typeof target.id === "string"
    ? <CheckSettings key={target.id} node={node} target={checkInfo(node, target.id)} connect={target.connect === true} /> : null;
  return { open, dialog };
}

export type Target = ReturnType<typeof checkInfo>;

export const infraLabel = (node: SoftwareNode) => serviceType(node.type) ? "sw.baseCheck" : "nd.aspectInfra";

// Never include query parameters, fragments or credentials in a row.
function pathOf(url: unknown) {
  try {
    const { pathname } = new URL(String(url));
    return pathname === "/" ? "" : " " + pathname;
  } catch { return ""; } // an incomplete target from before
}

// One check, the same way in the overview and in the monitoring tab.
export function CheckRow({ node, target, onOpen, children }: Props & { target: Target; children?: ReactNode }) {
  const { t } = useTranslation();
  const { id, infra, name, probe, reading, status, reason } = target;
  const method = isAgentProbe(probe) ? t("monitor.agent") : isContainerProbe(probe) ? t("monitor.container") : probe?.type === "system" ? t("monitor.system") : probe && checkName(probe.type);
  const place = probe?.type === "tcp" && probe.port ? " " + probe.port : probe?.type === "http" ? pathOf(probe.url) : "";
  const live = reason === "result";
  const message = checkMessage(t, reading?.message);
  const mcp = mcpInfo(node, id);
  const tools = mcp?.tools !== undefined && t("mcpServer.toolsCount", { count: mcp.tools });
  const detail = mcp && (!probe || live && status === "ok") ? mcp.read?.auth && !tools ? message : tools : !live ? reading && t("health.last", { state: t("status." + reading.status) }) : status !== "ok" && message ? message :
    reading?.latencyMs != null ? reading.latencyMs + " ms" : message;
  const parts = [method ? method + place : mcp?.transport && transportNames[mcp.transport], detail,
    reading?.lastCheckedAt && <HealthAge iso={reading.lastCheckedAt} />].filter(Boolean);
  // Without anything to open it only tells.
  const Row = onOpen ? "button" : "div";
  return <div className="node-monitor-line" data-state={status}>
    <Row className="node-monitor-row" data-state={status} data-check={id}
      {...(onOpen && { type: "button", "aria-haspopup": "dialog", onClick: () => onOpen(id) })}>
      {infra ? <NodeIcon node={node} size={25} /> :
        <CardIcon mode="software" softwareNode={node} id={id} size={24} />}
      <span className="node-monitor-name">
        <strong>{infra ? t(infraLabel(node)) : name}</strong>
        {probe || mcp ? <span>{parts.map((part, i) => <Fragment key={i}>{i > 0 && " · "}{part}</Fragment>)}</span>
          : !children && onOpen && <span>{t("monitor.add")}</span>}
      </span>
      <span className="node-monitor-state">{t(live || status === "unmonitored" ? "status." + status : "health." + reason)}</span>
      {!children && onOpen && <span className="node-monitor-arrow" aria-hidden="true">›</span>}
    </Row>
    {children}
  </div>;
}

export function Monitoring({ node, onOpen: openCheck, onJob }: Props & { onJob: (id?: string) => void }) {
  const { t } = useTranslation();
  const { canEdit } = useAuth(), onOpen = canEdit ? openCheck : undefined;
  const { collector, updateNode } = useDorack();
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
  const periods = new Set(watched.map(row => isReported(row.probe) ? AGENT_PERIOD_MS : row.check?.periodMs ?? collector?.intervalMs));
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
        {canEdit && <button type="button" aria-expanded={confirm} disabled={busy}
          onClick={() => setConfirm(!confirm)}>{t(maintenance ? "monitor.resume" : "monitor.pause")}</button>}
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
      <CheckRow node={node} target={infra} onOpen={onOpen} />
    </section>
    {software.length > 0 && <section>
      <header><h3>{t("health.summary", { count: software.length })}</h3>
        <span>{t("monitor.coverage", { n: software.filter(s => s.status !== "unmonitored").length, total: software.length })}</span>
      </header>
      {software.sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status)).map(item =>
        <CheckRow key={item.id} node={node} target={item} onOpen={onOpen} />)}
    </section>}
    {!!watched.length && <div className="node-monitor-meta">
      {periods.size > 1 ? <span>{t("monitor.varies")}</span> : !!period &&
        <span>{t("sw.interval")} {t("sw.seconds", { count: period / 1000 })}</span>}
    </div>}
    {canEdit && watched.length > 1 && <div className="node-monitor-primary">
      <span>{t("monitor.primary")}</span>
      <Dropdown ariaLabel={t("monitor.primary")} value={primary} disabled={busy}
        options={watched.map(item => ({ value: item.id, label: item.infra
          ? t(infraLabel(node)) : item.name }))}
        onChange={statusPrimary => { if (statusPrimary !== primary) void apply({ statusPrimary }); }} />
    </div>}
    <Jobs node={node} onOpen={onJob} />
  </div>;
}
