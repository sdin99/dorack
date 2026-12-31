import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { DismissOnBack } from "@/lib/DismissOnBack";
import { useAuth } from "@/lib/auth/AuthProvider";
import { useDorack } from "@/lib/data-source/DorackData";
import { checkMessage } from "@/lib/check-message";
import { fetchNodeAgent, testProbe, WriteError, type ProbeTestResult } from "@/lib/data-source/api";
import { Dropdown } from "@/components/Dropdown";
import { GuideLink } from "@/components/GuideLink";
import { NodeIcon } from "@/components/icons/NodeIcon";
import { CardIcon } from "./CardGallery";
import { AgentCheck } from "./AgentCheck";
import { agentKey, isWindows, removeCommand, useAgentSetup } from "./agent";
import { FreshnessField } from "./FreshnessField";
import { ProgramHint } from "./ProgramHint";
import { allowedProbeTypesFor, checkName, checksFor, program, softwareIds } from "./node-detail-schema";
import { dockerHostOf, makeDraft, namespaceOf, editDraft, endpoint, checkProbe, usualUrl, validTarget, type Draft, type SoftwareNode } from "./software-settings";
import type { Target } from "./Monitoring";
import { newDuplicate, serviceType } from "../../../../api/src/lib/service-software";
import { customId } from "../../../../api/src/lib/custom-software";
import { mcpInfo } from "./mcp";
import { programApi } from "../../../../api/src/lib/program-apis";
import { isAgentProbe, LOST_AFTER_MS } from "../../../../api/src/agents/policy";

const refusal = (e: unknown, otherwise: string) => e instanceof WriteError && e.code === "admin_only" ? "access.tokenCheck" : otherwise;

type Confirmation = "discard" | "stop" | "reset" | "disconnect";

// `connect` opens it with the install command, as right after adding a server.
export function CheckSettings({ node, target, connect }: { node: SoftwareNode; target: Target; connect?: boolean }) {
  const { t, i18n } = useTranslation();
  const { isAdmin } = useAuth();
  const { NODES, collector, updateNode, refreshNodes } = useDorack();
  const navigate = useNavigate();
  const { id, name, infra, status, check, reading, reason } = target;
  const [around] = useState(() => infra ? { dockerHost: dockerHostOf(node, NODES), namespace: namespaceOf(node, NODES) } : {});
  const { dockerHost } = around;
  const [initial, setInitial] = useState(() => makeDraft(node, id, around));
  const [draft, setDraft] = useState(connect && infra && !initial.monitor ? { ...initial, monitor: true, type: "agent" } : initial);
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [test, setTest] = useState<ProbeTestResult | "running" | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const pointerOutside = useRef(false);
  const request = useRef(0);
  const title = useId();
  const { type, monitor } = draft;
  const byAgent = type === "agent";
  // Its host's agent lists it. There is no address, and no schedule to set.
  const byHost = type === "container";
  const reported = byAgent || byHost;
  const host = useQuery({ queryKey: agentKey(draft.hostUid), queryFn: () => fetchNodeAgent(draft.hostUid),
    enabled: byHost && monitor && !!draft.hostUid, refetchInterval: 5000 }).data?.agent;
  const setup = useAgentSetup(node.uid, byAgent && monitor);
  // Until a host connects there is nothing to save, and nothing to lose.
  const waiting = byAgent && monitor && !setup.agent;
  // Connecting switches the node over while this window waits for it.
  const usesAgent = infra && isAgentProbe(node.meta.probe);
  const onWindows = isWindows(setup.agent?.host?.os);
  if (byAgent && usesAgent && !(initial.monitor && initial.type === "agent")) {
    const connected = makeDraft(node, id, around);
    setInitial(connected);
    setDraft(connected);
  }
  const profile = !infra ? node.meta.softwareSettings?.[id] : undefined;
  const saved = target.probe ?? profile?.endpoint;
  const ip = String(node.meta.manual?.ip ?? "");
  const pg = type === "postgresql";
  const binding = collector?.postgresTargets?.find(entry => entry.nodeId === node.id);
  const valid = pg ? !!binding && binding.host === draft.host && binding.port === Number(draft.port) &&
    binding.database === draft.database : validTarget(draft, ip);
  // Nothing is wrong yet with a field that nobody has filled in.
  const typed = type === "tcp" ? !!draft.port.trim() : type !== "http" && type !== "mcp" && !programApi(type) || !!draft.url.trim();
  const installed = softwareIds(node);
  const stale = !saving && ((!infra && !installed.includes(id)) ||
    JSON.stringify(makeDraft(node, id, around)) !== JSON.stringify(initial));
  const changed = !waiting && (initial.monitor !== monitor || (monitor && JSON.stringify(initial) !== JSON.stringify(draft)));
  // The API drops the old reading on a target or timeout change, but retains
  // it across cadence, freshness and threshold changes, and for one agent.
  const reset = initial.monitor && monitor && !(byAgent && initial.type === "agent") && (initial.timeout !== draft.timeout ||
    JSON.stringify(endpoint(draft)) !== JSON.stringify(endpoint(initial)));
  const probe = checkProbe(draft, initial, saved);
  const active = monitor ? probe : null;
  const duplicate = monitor && (serviceType(node.type) || installed.some(customId)) &&
    newDuplicate(node.meta, infra ? { ...node.meta, probe } :
      { ...node.meta, softwareProbes: { ...node.meta.softwareProbes, [id]: probe } })?.find(key => key !== id);
  const blocked = !!duplicate || (monitor && !valid) || waiting || stale || saving;
  const sweep = collector?.intervalMs || 30000;
  const duration = (ms: number) => t("sw.seconds", { count: ms / 1000 });
  const protocol = (value: string) => value === "agent" ? t("monitor.agent") : value === "container" ? t("monitor.container") : value === "system" ? t("monitor.system") : checkName(value);
  const live = reason === "result";
  const activeLabel = t(live || status === "unmonitored" ? "status." + status : "health." + reason);
  const detail = infra ? t("nd.aspectInfra") : node.name;
  const allowed = checksFor(isAdmin, allowedProbeTypesFor(node, id));
  const protocols = [...new Set([...(dockerHost ? ["container"] : []), ...allowed.flatMap(value => infra && isAdmin && value === "system" ? ["agent", value] : value), initial.type])];

  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useLayoutEffect(() => {
    dialog.current?.querySelector<HTMLElement>(confirm ? ".check-settings-keep" : ".check-settings-back")?.focus({ preventScroll: true });
  }, [confirm]);
  useEffect(() => { if (leaving) navigate(-1); }, [leaving, navigate]);
  const begun = useRef(false);
  useEffect(() => {
    if (draft === initial || begun.current) return;
    begun.current = true;
    void setup.begin();
  }, []);

  function close() {
    if (saving) return;
    if (confirm) setConfirm(null);
    else if (changed) setConfirm("discard");
    else setLeaving(true);
  }
  function edit(partial: Partial<Draft>) {
    request.current++;
    setTest(null);
    setFailed(null);
    setDraft(editDraft(node, draft, partial));
  }
  function protocolChange(value: string) {
    if (value === "postgresql") {
      edit({ type: value, host: binding?.host ?? "", port: String(binding?.port ?? ""), database: binding?.database ?? "" });
    } else if (value === "agent") {
      edit({ type: value });
      if (!byAgent) void setup.begin();
    } else if (pg) edit({ type: value, host: initial.host, port: initial.port, database: "" });
    else edit({ type: value });
  }
  async function run() {
    if (blocked || test === "running") return;
    const seq = ++request.current;
    setTest("running");
    try {
      const result = await testProbe(node.id, probe);
      if (seq === request.current) setTest(result);
    } catch (e) {
      if (seq === request.current) setTest({ status: "err", message: t(refusal(e, "sw.testError")) });
    }
  }
  async function save() {
    if (!changed || blocked || test === "running") return;
    if (!monitor && confirm !== "stop") return setConfirm("stop");
    if (reset && confirm !== "reset") return setConfirm("reset");
    setSaving(true);
    setFailed(null);
    // Only move an endpoint between the saved profile and active probes when
    // switching monitoring on/off. Keep notes, field modes and edge IDs intact.
    const meta: Record<string, unknown> = infra ? { probe: active } : { softwareProbes: { [id]: active } };
    if (!infra && initial.monitor !== monitor) {
      const next = { ...profile };
      if (monitor) delete next.endpoint;
      else next.endpoint = target.probe;
      meta.softwareSettings = { [id]: next };
    }
    try {
      await updateNode(node.id, { meta });
      setLeaving(true);
    } catch (e) {
      setSaving(false);
      setConfirm(null);
      setFailed(refusal(e, "sw.failed"));
    }
  }
  async function disconnect() {
    setSaving(true);
    setFailed(null);
    try {
      await setup.disconnect();
      await refreshNodes();
      setLeaving(true);
    } catch {
      setSaving(false);
      setConfirm(null);
      setFailed("sw.failed");
    }
  }
  const field = (key: "host" | "port" | "url" | "expect" | "namespace" | "object" | "pve" | "checkPort", label: string) =>
    <label>{label}<input className="nf-input" autoComplete="off" spellCheck={false}
      value={draft[key]} inputMode={key === "port" || key === "checkPort" ? "numeric" : undefined}
      placeholder={key === "host" ? ip : key === "expect" ? "2xx" : key === "url" && type === "mcp" ? t("mcpServer.addressPh") : key === "port" && type === "system" ? "9100" : key === "url" && programApi(type) ? usualUrl(node, type) : ""}
      onChange={e => edit({ [key]: e.target.value })} /></label>;
  const choice = (label: string, key: "timeout" | "threshold" | "interval" | "lostAfter", values: number[], render: (n: number) => string) =>
    <div>{label}<Dropdown ariaLabel={label} value={String(draft[key])} onChange={n => edit({ [key]: Number(n) })}
      options={[...new Set([...values, draft[key]])].map(n => ({ value: String(n), label: render(n) }))} /></div>;
  const threshold = choice(t("sw.threshold"), "threshold", [1, 2, 3, 5], count => t("sw.attempts", { count }));
  const warning = !monitor ? (usesAgent ? "agent.stopHint" : infra ? "monitor.stopInfra" : "sw.stopHint") : "monitor.resetHint";
  const question = { discard: "sw.discard", stop: "sw.stop", reset: "monitor.reset", disconnect: "agent.disconnectTitle" };
  const consequence = { discard: "sw.discardHint", stop: warning, reset: warning,
    disconnect: usesAgent ? "agent.disconnectHint" : "agent.disconnectIdle" };
  return <dialog className="check-settings" ref={dialog} aria-labelledby={title} aria-modal="true" role="dialog"
    onCancel={event => { event.preventDefault(); close(); }}
    onPointerDown={event => { pointerOutside.current = event.target === event.currentTarget; }}
    onPointerCancel={() => { pointerOutside.current = false; }}
    onClick={event => {
      if (pointerOutside.current && event.target === event.currentTarget) close();
      pointerOutside.current = false;
    }}>
    {!leaving && (changed || confirm || saving) && <DismissOnBack dismiss={close} unsaved={changed || saving} />}
    <div className="check-settings-panel">
      <header>
        <button className="check-settings-back" aria-label={t("action.back")} onClick={close} disabled={saving}>←</button>
        <h2 id={title}>{t("nd.openMonitoringSettings")}</h2>
        <GuideLink page={type === "mcp" || programApi(type) ? "ai-servers/" : draft.objectKey === "cnpg" ? "adapters/" : "monitoring/"} />
        <button aria-label={t("action.close")} onClick={close} disabled={saving}>×</button>
      </header>
      <div className="check-settings-body" inert={saving}>
        <div className="check-settings-target" data-state={status}>
          {infra ? <NodeIcon node={node} size={30} /> : <CardIcon mode="software" softwareNode={node} id={id} size={30} />}
          <span className="node-monitor-name"><strong>{name}</strong><span>{detail}</span></span>
          <strong className="node-monitor-state">{activeLabel}</strong>
        </div>
        {stale && <p role="alert" className="node-monitor-error">{t("sw.stale")}</p>}
        {confirm ? <section className="check-settings-warning">
          <h3>{t(question[confirm])}</h3>
          <p>{t(consequence[confirm], { name })}</p>
          {confirm === "disconnect" && <p>{t(onWindows ? "agent.uninstallWindows" : "agent.uninstall")} <code>{removeCommand(onWindows)}</code></p>}
        </section> : <>
          {reading && !(byAgent && usesAgent) && <section className="check-settings-reading" data-state={status}>
            <strong>{live && (reading.consecutiveFailures ?? 0) > 0 ?
              t("monitor.failures", { count: reading.consecutiveFailures }) : t("health.last", { state: t("status." + reading.status) })}</strong>
            {reading.message && <p>{checkMessage(t, reading.message)}</p>}
            {reading.message !== checkMessage(t, reading.message) && reading.status !== "ok" && <p><code>{reading.message}</code></p>}
            <p>{Number.isFinite(Date.parse(reading.lastCheckedAt)) &&
              <time dateTime={reading.lastCheckedAt}>{new Date(reading.lastCheckedAt).toLocaleString(i18n.language)}</time>}
              {reading.latencyMs != null && " · " + reading.latencyMs + " ms"}</p>
          </section>}
          {mcpInfo(node, id)?.transport === "stdio" ? <p>{t("mcpServer.stdio")}</p> : <><div className="check-settings-toggle">
            <h3>{t("monitor.enabled")}</h3>
            <button type="button" className="sw-switch" role="switch" aria-checked={monitor}
              aria-label={t("monitor.enabled")} onClick={() => {
                edit({ monitor: !monitor });
                if (!monitor && byAgent) void setup.begin();
              }}><span /></button>
          </div>
          {monitor ? <>
            <div className="check-settings-fields">
              <div className={"check-settings-pair " + (reported ? "check-settings-single" : "check-settings-options")}>
                <div>{t("monitor.method")}<Dropdown value={type} ariaLabel={t("monitor.method")}
                  options={protocols.map(value => ({ value, label: protocol(value) }))} onChange={protocolChange} /></div>
                {!reported && choice(t("monitor.timeout"), "timeout", [0, 1000, 3000, 5000, 10000, 15000], ms =>
                  ms ? duration(ms) : t("monitor.inherit", { value: duration(collector?.timeoutMs ?? 5000) }))}
              </div>
              {byAgent ? <div className="agent-check">
                <AgentCheck setup={setup} name={node.name} os={node.meta.manual?.os || node.meta.observed?.os} checkPort={!!node.meta.probe?.checkPort}
                  replaces={initial.monitor && initial.type !== "agent" ? protocol(initial.type) : undefined}
                  onDisconnect={() => setConfirm("disconnect")} />
                {setup.agent && <>
                  {choice(t("agent.lostAfter"), "lostAfter", LOST_AFTER_MS, ms => ms < 60000 ? duration(ms) : t("agent.minutes", { count: ms / 60000 }))}
                  {draft.lostAfter === LOST_AFTER_MS[0] && <p>{t("agent.lostSoon")}</p>}
                  <div className="check-settings-pair check-settings-options">
                    {field("checkPort", t("agent.checkPort"))}{draft.checkPort && field("host", t("sw.host"))}
                  </div>
                  <p>{t("agent.checkPortHint")}</p>
                </>}
              </div> : byHost ? <div>{t("containers.which")}
                <Dropdown value={draft.container} ariaLabel={t("containers.which")} onChange={container => edit({ container })}
                  options={[...new Set([draft.container, ...(host?.containers ?? []).map(c => c.name)])]
                    .map(name => ({ value: name, label: name || t("containers.pick") }))} />
                <p>{t(host && host.docker?.state !== "on" ? "containers.unlisted" : "containers.hint")}</p>
              </div> : pg ? <div className="check-settings-binding">
                {valid ? <code>{draft.host}:{draft.port} / {draft.database}</code> : <>
                  <p>{t(binding ? "pg.changed" : "pg.missing")}</p>
                  {binding && <button className="nf-btn" onClick={() => protocolChange(type)}>{t("pg.rebind")}</button>}
                </>}
              </div> : type === "mcp" || programApi(type) ? <>{field("url", t("sw.address"))}<ProgramHint type={type} /></> : type === "http" ? <>{field("url", "URL")}{field("expect", t("sw.expect"))}</> :
                type === "k8s" ? !draft.objectKey ? field("namespace", t("infraChange.names.k8s_namespace")) : <>
                  <div className="check-settings-pair">{field("namespace", t("infraChange.names.k8s_namespace"))}{field("object", t("monitor.object." + draft.objectKey))}</div>
                  <p>{t(draft.objectKey === "cnpg" ? "monitor.objectCnpg" : "monitor.objectHint")}</p></> :
                type === "proxmox" ? <>{field("pve", t("sw.pve"))}{field("host", t("sw.host"))}</> :
                <div className="check-settings-pair">{field("host", t("sw.host"))}{field("port", t("sw.port"))}</div>}
              {type === "system" && <p>{t("monitor.systemHint")}</p>}
              {reported ? null : infra ? threshold : <div className="check-settings-pair check-settings-options">
                {choice(t("sw.interval"), "interval", [0, sweep * 2, sweep * 5, sweep * 10], ms => duration(ms || sweep))}
                {threshold}
              </div>}
              {!reported && <FreshnessField value={draft.freshness} interval={infra ? 0 : draft.interval} onChange={freshness => edit({ freshness })} />}
            </div>
            {check && !reported && <p>{t("monitor.savedPolicy", { period: duration(check.periodMs), validity: duration(check.validForMs) })}</p>}
            {!pg && !byHost && !valid && <p className={typed ? "node-monitor-error" : undefined}>{t(byAgent ? "agent.portInvalid" : type === "mcp" || programApi(type) ? "sw.invalidAddress" : "sw.invalid")}</p>}
            {duplicate && <p role="alert" className="node-monitor-error">{t("monitor.duplicate", {
              name: duplicate === "infra" ? t("sw.baseCheck") : program(node, duplicate)?.name ?? duplicate,
            })}</p>}
            {node.meta.maintenance || collector?.enabled === false ?
              <p>{t(node.meta.maintenance ? "sw.maintenance" : "sw.paused")}</p> : null}
            {!reported && <div className="check-settings-test">
              <button className="nf-btn" disabled={blocked || test === "running"} onClick={run}>
                {test === "running" ? t("sw.running") : t("monitor.test")}
              </button><p>{t("monitor.testHint")}</p>
            </div>}
            {test && test !== "running" && <p role="status" data-state={test.status} className="check-settings-result">
              {t("status." + test.status)}{test.latencyMs != null && " · " + test.latencyMs + " ms"}
              {test.message && " · " + checkMessage(t, test.message)}
              {test.status !== "ok" && test.message !== checkMessage(t, test.message) && <code>{test.message}</code>}
            </p>}
          </> : !initial.monitor && <p>{t("monitor.startHint")}</p>}</>}
          {changed && <p className="check-settings-notice">{(!monitor || reset) && t(warning) + " "}{t("history.operational")}</p>}
        </>}
      </div>
      {failed && <p role="alert" className="node-monitor-error">{t(failed)}</p>}
      <footer>
        <button className="nf-btn check-settings-keep" disabled={saving} onClick={close}>
          {t(confirm === "disconnect" ? "action.cancel" : confirm ? "nd.keepEditing" : waiting ? "action.close" : "action.cancel")}
        </button>
        {confirm === "discard" ?
          <button className="nf-btn nf-btn--danger" onClick={() => setLeaving(true)}>{t("nd.discardTags")}</button> :
          confirm === "disconnect" ?
          <button className="nf-btn nf-btn--danger" disabled={saving} onClick={disconnect}>{t(saving ? "agent.disconnecting" : "agent.disconnect")}</button> :
          waiting ? null :
          <button className={"nf-btn " + (confirm ? "nf-btn--danger" : "nf-btn--primary")}
            disabled={blocked || !changed || test === "running"} onClick={save}>
            {t(saving ? "action.saving" : confirm === "stop" ? "sw.stop" : confirm === "reset" ? "monitor.resetSave" : "monitor.save")}
          </button>}
      </footer>
    </div>
  </dialog>;
}
