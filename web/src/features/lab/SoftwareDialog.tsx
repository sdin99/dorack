import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { DismissOnBack } from "@/lib/DismissOnBack";
import { Dropdown } from "@/components/Dropdown";
import { NodeIcon } from "@/components/icons/NodeIcon";
import { gap } from "@/i18n/units";
import { useAuth } from "@/lib/auth/AuthProvider";
import { useDorack } from "@/lib/data-source/DorackData";
import { checkMessage } from "@/lib/check-message";
import { removalHint, settingsHint } from "@/lib/history";
import { testProbe, WriteError, type ProbeTestResult } from "@/lib/data-source/api";
import { FreshnessField } from "./FreshnessField";
import { useLiveNode } from "./agent";
import { CardIcon, ProgramIcon } from "./CardGallery";
import { Glyph } from "./InfraTypeDialog";
import { ProgramHint } from "./ProgramHint";
import { program, newProgramId, allowedProbeTypesFor, checksFor, canonicalType, checkName, isWidget, fieldHint, collectedValue, fieldValue, foundVersion, fieldModes, resolveFieldMode,
  softwareForInfra, softwareIds, type FieldMode } from "./node-detail-schema";
import { MCP, newMcp, transportNames } from "./mcp";
import { cleanCustom, editDraft, endpoint, fieldsFor, makeDraft, softwarePatch, usualUrl, validTarget, type Draft, type SoftwareNode } from "./software-settings";
import "./SoftwareDialog.css";
import { newDuplicate, serviceType } from "../../../../api/src/lib/service-software";
import { customAllowed, customId, customIcons, nameKey, validCustom, type CustomSoftware } from "../../../../api/src/lib/custom-software";
import { mcpTransports, type McpServer } from "../../../../api/src/lib/mcp-servers";
import { programApi } from "../../../../api/src/lib/program-apis";

const tabs = ["basic", "connection", "monitor"] as const;
type Tab = typeof tabs[number];
type Prompt = "remove" | "stop" | "discard";
type Props = {
  node: SoftwareNode;
  initialId?: string;
  view?: Tab | "remove";
  onClose: () => void;
};
const small = () => window.matchMedia("(max-width: 759px)").matches;

function Confirm({ title, message, busy, cancel, accept }: {
  title: string; message: string; busy: boolean; cancel: () => void; accept: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const { t } = useTranslation();
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return <dialog ref={ref} className="ic-confirm" aria-labelledby="sw-question"
    onCancel={e => { e.preventDefault(); if (!busy) cancel(); }}>
    <header className="ic-head"><h2 id="sw-question">{title}</h2></header>
    <div className="ic-confirm-body">{message}</div>
    <footer className="ic-foot">
      <button className="nf-btn" disabled={busy} onClick={cancel}>{t("action.cancel")}</button>
      <button className="nf-btn nf-btn--danger" disabled={busy} onClick={accept}>{busy ? t("action.saving") : title}</button>
    </footer>
  </dialog>;
}

export function SoftwareDialog({ node: saved, initialId, view = "basic", onClose }: Props) {
  const node = useLiveNode(saved);
  const { t, i18n } = useTranslation(), space = gap(i18n.language);
  const { isAdmin } = useAuth();
  const { NODES, EDGES, updateNode, collector } = useDorack();
  const installed = softwareIds(node);
  const catalog = softwareForInfra(canonicalType(node.type) || node.type).map(it => it.id);
  const first = initialId && program(node, initialId) ? initialId : installed.find(id => program(node, id)) ?? catalog[0];
  const [draft, setDraft] = useState(() => makeDraft(node, first));
  const [initial, setInitial] = useState(draft);
  const [start, setStart] = useState<CustomSoftware>();
  const [typing, setTyping] = useState(false);
  const [registered, setRegistered] = useState(installed.includes(first));
  const [query, setQuery] = useState("");
  const [review, setReview] = useState(!!initialId);
  const [tab, setTab] = useState<Tab>(view === "remove" ? "basic" : view);
  const [manage, setManage] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [needsProfile, setNeedsProfile] = useState(false);
  const [prompt, setPrompt] = useState<Prompt | null>(view === "remove" ? "remove" : null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const refusal = (e: unknown, otherwise: string) => e instanceof WriteError && e.code === "admin_only" ? "access.tokenCheck" : otherwise;
  const [test, setTest] = useState<ProbeTestResult | "running" | null>(null);
  const seq = useRef(0);
  const panel = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const pending = useRef<() => void>(onClose);
  const { id, type, monitor } = draft;
  const custom = draft.custom;
  const creating = !!custom && !registered;
  const mcp = custom?.mcp;
  const stdio = mcp?.transport === "stdio";
  const item = program(node, id) ?? (creating ? { name: t(mcp ? "mcpServer.name" : "sw.direct"), entries: [] } : undefined);
  const byName = (key: string) => key === MCP ? t("mcpServer.name") : program(node, key)?.name ?? key;
  const duplicateName = installed.find(key => key !== id && (custom || customId(key)) &&
    nameKey(byName(key)) === nameKey(custom?.name ?? byName(id)));
  const invalidRepo = !!mcp && !validCustom({ ...cleanCustom(custom), name: "-", version: "" });
  const invalidName = !!duplicateName || invalidRepo || (custom && !validCustom(cleanCustom(custom)));
  const exact = query.trim() && [...installed, ...catalog, MCP].find(k => nameKey(byName(k)) === nameKey(query));
  const ip = String(node.meta.manual?.ip ?? "");
  const pg = id === "postgresql" && type === "postgresql";
  const ownApi = type === "mcp" || !!programApi(type);
  const protocol = checkName(type);
  const target = collector?.postgresTargets?.find(p => p.nodeId === node.id);
  const valid = pg ? !!target && draft.host === target.host && Number(draft.port) === target.port &&
    draft.database === target.database : validTarget(draft, ip);
  const changed = JSON.stringify(initial) !== JSON.stringify(draft);
  const patch = softwarePatch(node, draft, initial);
  const service = serviceType(node.type);
  const duplicates = (service || custom || installed.some(customId)) && monitor && patch.meta.softwareProbes
    ? newDuplicate(node.meta, { ...node.meta, softwareProbes: {
        ...node.meta.softwareProbes, ...patch.meta.softwareProbes as Record<string, unknown>,
      } }) : undefined;
  const conflict = duplicates?.find(key => key !== id);
  const historyHint = settingsHint(node, patch, id);
  const changedTarget = JSON.stringify(endpoint(initial)) !== JSON.stringify(endpoint(draft));
  const hasTarget = ownApi ? draft.url.trim() : type === "http" ? draft.url.trim() || draft.expect.trim() : draft.port || draft.host.trim();
  const needsFix = !stdio && !valid && (monitor || (changedTarget && !!(pg || hasTarget)));
  const stale = !busy && (installed.includes(id) !== registered || !catalog.includes(id) && !registered && !(creating && customAllowed(node.type)) ||
    JSON.stringify(makeDraft(node, id, {}, start)) !== JSON.stringify(initial));
  const assessment = node.currentHealth?.checks[id];
  const health = node.meta.observed?.software?.[id]?.health;
  const preview = test && test !== "running" ? test.observed : undefined;
  const snapshot = preview ?? (!changedTarget ? node.meta.observed?.software?.[id] : undefined);
  // What a failed test or check could not read is not shown as current.
  const read = test && test !== "running" ? test.observed?.mcp :
    changedTarget || health?.status === "err" ? undefined : node.meta.observed?.software?.[id]?.mcp;
  const foundVersionHere = read?.version ?? (changedTarget ? undefined : node.meta.observed?.software?.[id]?.mcp?.version);
  const version = snapshot?.pgVersion;
  const readings: Record<string, unknown> = pg && snapshot?.pgCheckedAt
    ? { ...snapshot, pgDatabase: draft.database } : {};
  const pgFailed = test && test !== "running" ? test.status !== "ok" :
    !changedTarget && health && (assessment?.status ?? health.status) !== "ok";
  const sweep = collector?.intervalMs || 30000;
  const paused = collector?.enabled === false || !!node.meta.maintenance;
  const interval = draft.interval || sweep;
  const periodLabel = (ms: number) => t("sw.seconds", { count: ms / 1000 });
  const resultLabel = (r: ProbeTestResult) => t("status." + r.status) +
    (r.latencyMs != null ? " · " + r.latencyMs + " ms" : "");
  const address = pg ? (draft.host ? draft.host + ":" + draft.port + " / " + draft.database : "") :
    ownApi || type === "http" ? draft.url : type === "k8s" ? draft.namespace : type === "proxmox"
    ? draft.pve : [draft.host || ip, draft.port || (type === "system" ? "9100" : "")].filter(Boolean).join(":");
  const incoming = EDGES.filter(e => e.targetId === node.id && e.type !== "contains" && NODES[e.sourceId]);
  const linked = incoming.filter(e => draft.edgeIds.includes(e.id));
  const groups = new Map<string, string[]>();
  // First among the AI programs, since it is not one product of many.
  const firstAi = catalog.find(key => program(node, key)?.category === "AI");
  const offered = !customAllowed(node.type) ? catalog : firstAi ? catalog.flatMap(key => key === firstAi ? [MCP, key] : key) : [...catalog, MCP];
  for (const key of new Set([...installed, ...offered])) {
    const tpl = key === MCP ? { name: byName(key), category: "AI", description: "Model Context Protocol" } : program(node, key);
    if (!tpl) continue;
    const group = installed.includes(key) ? "registered" : tpl.category;
    const label = t("sw.groups." + group, { defaultValue: group });
    if (!nameKey([customId(key) ? "" : key, tpl.name, label, tpl.category, tpl.description].join(" ")).includes(nameKey(query))) continue;
    const list = groups.get(label) ?? [];
    groups.set(label, [...list, key]);
  }

  const empty = !groups.size && !!query.trim();
  if (empty && installed.length) groups.set(t("sw.onNode", { name: node.name }), installed.filter(key => program(node, key)));

  useLayoutEffect(() => {
    const root = document.getElementById("root");
    const trigger = document.activeElement as HTMLElement | null;
    const inert = root?.inert;
    if (!panel.current) return;
    if (root) root.inert = true;
    if (!small() && !initialId) search.current?.focus();
    else panel.current?.focus();
    panel.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
    return () => {
      if (root) root.inert = !!inert;
      trigger?.focus({ preventScroll: true });
    };
  }, [initialId]);

  function edit(values: Partial<Draft>, connection = false) {
    setDraft(prev => editDraft(node, prev, values));
    setFailed(null);
    if (connection) { seq.current++; setTest(null); }
  }
  function leave(action: () => void) {
    if (busy) return;
    if (!changed) return action();
    pending.current = action;
    setPrompt("discard");
  }
  function choose(key: string, begin?: CustomSoftware) {
    if (key === id) {
      setReview(true);
      if (small()) panel.current?.focus();
      return;
    }
    leave(() => {
      const next = makeDraft(node, key, {}, begin);
      setStart(begin);
      setTyping(false);
      seq.current++;
      setTest(null);
      setDraft(next.custom && !begin && !installed.includes(key) ?
        { ...next, custom: { ...next.custom, name: query.trim().slice(0, 80) } } : next);
      setQuery("");
      setInitial(next);
      setRegistered(installed.includes(key));
      setFailed(null);
      setManage(false);
      setAdvanced(false);
      setNeedsProfile(false);
      setTab("basic");
      setReview(true);
      if (small()) panel.current?.focus();
    });
  }
  function back() {
    setReview(false);
    requestAnimationFrame(() => panel.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus());
  }
  async function tryConnection() {
    if (!valid || test === "running") return;
    const request = ++seq.current;
    setTest("running");
    try {
      const result = await testProbe(node.id, endpoint(draft));
      if (request !== seq.current) return;
      setTest(result);
      // The server has shown how it answers, whatever was chosen.
      const { transport } = result.observed?.mcp ?? {};
      if (transport) setDraft(prev => prev.custom?.mcp ? { ...prev, custom: { ...prev.custom, mcp: { ...prev.custom.mcp, transport } } } : prev);
    } catch (e) {
      if (request === seq.current) setTest({ status: "err", message: t(refusal(e, "sw.testError")) });
    }
  }
  async function save(remove = false) {
    if (busy || stale) { setPrompt(null); return; }
    if (!remove && invalidName) { setTab("basic"); return; }
    if (!remove && (needsFix || conflict)) { setTab("connection"); return; }
    if (!remove && initial.monitor && !monitor && prompt !== "stop") return setPrompt("stop");
    setBusy(true);
    setFailed(null);
    const rest = installed.filter(k => k !== id);
    try {
      await updateNode(node.id, remove ? { meta: { software: rest.length ? rest : null } }
        : patch);
      onClose();
    } catch (e) {
      setBusy(false);
      setPrompt(null);
      setFailed(refusal(e, "sw.failed"));
    }
  }
  const field = (label: string, key: "host" | "port" | "url" | "expect" | "namespace" | "pve") =>
    <label className="sw-field">{label}
      <input className="nf-input" value={draft[key]} inputMode={key === "port" ? "numeric" : undefined}
        placeholder={key === "host" ? ip : key === "expect" ? "2xx" : key === "url" && mcp ? t("mcpServer.addressPh") : key === "url" && ownApi ? usualUrl(node, type) : undefined}
        onChange={e => edit({ [key]: e.target.value }, true)} />
    </label>;
  const setMcp = (values: Partial<McpServer>) => edit({ custom: { ...custom!, mcp: { ...mcp!, ...values } } });
  const about = (label: string, key: "made" | "repo" | "client", max: number, placeholder?: string) => <label className="sw-field">{label}
    <input className="nf-input" value={mcp?.[key] ?? ""} maxLength={max} placeholder={placeholder}
      aria-invalid={key === "repo" && invalidRepo || undefined} onChange={e => setMcp({ [key]: e.target.value })} />
  </label>;
  const toolCount = <label className="sw-field">{t("mcpServer.tools")}
    <input className="nf-input" value={mcp?.tools ?? ""} inputMode="numeric" maxLength={4}
      onChange={e => { const digits = e.target.value.replace(/\D/g, ""); setMcp({ tools: digits ? Number(digits) : undefined }); }} />
  </label>;
  const icon = (key: string, size = 20) => key === MCP ? <ProgramIcon icon="plug" size={size} /> : key === id && custom
    ? <ProgramIcon icon={custom.icon} size={size} />
    : <CardIcon mode="software" softwareNode={node} id={key} size={size} />;
  const protocols = Array.from(new Set([...checksFor(isAdmin, allowedProbeTypesFor(node, id)), initial.type]));
  const title = t("sw.title");
  if (!item) return null;
  function selectProtocol(value: string) {
    setNeedsProfile(false);
    if (value === type && valid) return;
    if (value === "postgresql") {
      edit({ type: value, host: target?.host ?? "", port: String(target?.port ?? ""), database: target?.database ?? "" }, true);
    } else if (pg) {
      edit({ type: value, host: initial.host, port: initial.port, database: "" }, true);
    } else edit({ type: value }, true);
  }
  const runtime = <section className="sw-pg">
    <div className="sw-row">
      <h3>{t("pg.runtime")} <strong>{version ?? "—"}</strong></h3>
      <button className="sw-link" disabled={!valid || test === "running"} onClick={tryConnection}>
        {t(test === "running" ? "sw.running" : "pg.now")}
      </button>
    </div>
    <div role="status" className="sw-hint">
      {!valid ? t(target ? "pg.changed" : "pg.missing") : pgFailed ? t("pg.failed") :
        test === "running" ? t("sw.running") : preview ? t(monitor || tab === "basic" ? "pg.once" : "pg.preview") : !version ? t("pg.hint") : ""}
      {snapshot?.pgCheckedAt && <div>{t("pg.checked")} · {new Date(snapshot.pgCheckedAt).toLocaleString(i18n.language)}</div>}
    </div>
    {tab === "connection" && version && snapshot &&
      <div className="sw-pg-stats">
        <span>DB <b>{draft.database}</b></span>
        <span>{t("pg.size")} <b>{snapshot.dbSize}</b></span>
        <span>{t("pg.connections")} <b>{snapshot.connections}</b></span>
        {snapshot.pgRecovery && <span data-status="warn">{t("pg.recovery")}</span>}
      </div>}
  </section>;
  const modeOptions = fieldModes.map(value => ({ value, label: t("sw.mode." + value) }));
  const selectable = fieldsFor(id).filter(def => def.selectable);
  const modeFor = (key: string) => resolveFieldMode(draft.fieldModes[key], initial.fields[key], pg || !!foundVersion(node, id, key));
  const collecting = pg && monitor;
  function toggleCollection() {
    if (collecting) return edit({ monitor: false });
    if (!target) return setNeedsProfile(true);
    if (pg && !valid) return setTab("connection");
    if (!pg) selectProtocol("postgresql");
    edit({ monitor: true });
  }
  function changeMode(key: string, mode: FieldMode) {
    edit({ fieldModes: { ...draft.fieldModes, [key]: mode } });
  }
  function override(key: string) {
    const value = draft.fields[key] || String(readings[key] ?? foundVersion(node, id, key) ?? "");
    edit({ fields: { ...draft.fields, [key]: value }, fieldModes: { ...draft.fieldModes, [key]: "manual" } });
    requestAnimationFrame(() => {
      const input = panel.current?.querySelector<HTMLInputElement>('[data-field="' + key + '"] input');
      input?.focus();
      input?.select();
    });
  }
  const basic = <>
    {duplicateName && <div role="alert" className="nf-error">{t("sw.duplicateName")}
      <button type="button" className="sw-link" onClick={() => choose(duplicateName)}>
        {t("sw.openExisting", { name: byName(duplicateName) })}
      </button>
    </div>}
    {custom && <>
      <div className="sw-grid sw-identity">
        <label className="sw-field">{t("sw.programName")}
          <input className="nf-input" value={custom.name} required maxLength={80}
            aria-invalid={!!duplicateName} onChange={e => edit({ custom: { ...custom, name: e.target.value } })} />
        </label>
        {foundVersionHere && !custom.version && !typing ? <div className="sw-field">{t("sw.version")}
          <button type="button" className="sw-automatic" aria-label={t("sw.override", { field: t("sw.version") })} onClick={() => {
            edit({ custom: { ...custom, version: foundVersionHere } });
            setTyping(true);
          }}><span className="sw-value">{foundVersionHere}</span>
            <span className="spec-auto" title={t("nd.autoValue")}><Glyph name="auto" /></span></button>
        </div> : <label className="sw-field">{t("sw.version")}
          <input className="nf-input" value={custom.version} maxLength={64} autoFocus={typing}
            placeholder={foundVersionHere && t("sw.mode.collected", { value: foundVersionHere })}
            onChange={e => { setTyping(true); edit({ custom: { ...custom, version: e.target.value } }); }} />
        </label>}
      </div>
      {mcp ? <>
        <p className="sw-hint">{t("mcpServer.several")}</p>
        {about(t("mcpServer.made"), "made", 80, t("mcpServer.madePh"))}
        {about(t("mcpServer.repo"), "repo", 300, t("mcpServer.repoPh"))}
        {invalidRepo && <p className="nf-error" role="alert">{t("mcpServer.repoLogin")}</p>}
      </> : <div className="sw-field">{t("sw.icon")}
        <div className="sw-icons" role="group" aria-label={t("sw.icon")}>
          {customIcons.map(key => <button type="button" key={key} title={t("sw.icons." + key)}
            aria-label={t("sw.icons." + key)} aria-pressed={key === custom.icon}
            onClick={() => edit({ custom: { ...custom, icon: key } })}>
            <ProgramIcon icon={key} size={20} />
          </button>)}
        </div>
      </div>}
    </>}
    {!!selectable.length && <>
      {(!service || pg) && <section className="sw-collection">
        <div className="sw-row">
          <h3>{t("sw.collect")}</h3>
          <button type="button" className="sw-switch" role="switch" aria-checked={collecting}
            aria-label={t("sw.collect")} onClick={toggleCollection}><span /></button>
        </div>
        <div className="sw-row">
          <button className="sw-link" onClick={() => setTab("connection")}>
            {pg && address ? address : t("sw.connectionSettings")}<Glyph name="next" />
          </button>
          {pg && valid && <button className="sw-link" disabled={test === "running"} onClick={tryConnection}>
            {t(test === "running" ? "sw.running" : "pg.now")}
          </button>}
        </div>
        <div className="sw-hint" role="status">
          {(needsProfile && !target || pg && !valid) && <div>{t(target ? "pg.changed" : "pg.missing")}</div>}
          {collecting && paused && <div>{t(node.meta.maintenance ? "sw.maintenance" : "sw.paused")}</div>}
          {pg && valid && pgFailed && <div>{t("pg.failed")}</div>}
          {pg && preview && <div>{t("pg.once")}</div>}
          {pg && snapshot?.pgCheckedAt && <div>{t("pg.checked")} · {new Date(snapshot.pgCheckedAt).toLocaleString(i18n.language)}</div>}
        </div>
      </section>}
      <div className="sw-sources" data-advanced={advanced}>
      {selectable.map(def => {
        const { key } = def;
        const label = fieldHint(t, def);
        const mode = modeFor(key);
        if (!advanced && draft.fieldModes[key] === "unset") return null;
        const manual = mode === "auto" ? "" : draft.fields[key];
        const reading = readings[key], found = foundVersion(node, id, key);
        const editable = mode === "manual" || (!advanced && !collecting);
        const setValue = (value: string) => edit({
          fields: { ...draft.fields, [key]: value },
          ...(mode === "manual" ? {} : { fieldModes: { ...draft.fieldModes, [key]: "manual" as const } }),
        });
        const different = editable && reading != null && String(reading) !== manual.trim()
          && valid && !pgFailed && test !== "running";
        return <div className="sw-source" key={key} data-field={key}>
          <span>{label}</span>
          {advanced && <Dropdown ariaLabel={t("sw.mode.label", { field: label })} value={mode} options={modeOptions}
            onChange={v => changeMode(key, v as FieldMode)} />}
          {editable ?
            <input className="nf-input" aria-label={label} value={manual} placeholder={String(reading ?? (found ? t("sw.mode.collected", { value: found }) : t("sw.mode.enter")))}
              onChange={e => setValue(e.target.value)} /> :
            !advanced ? <button className="sw-automatic" aria-label={t("sw.override", { field: label })} onClick={() => override(key)}>
              <span className="sw-value">{String(reading ?? found ?? t(valid ? "sw.mode.waiting" : "sw.mode.required"))}</span>
              <span className="spec-auto" title={t("nd.autoValue")}><Glyph name="auto" /></span>
            </button> :
            <span className="sw-value" data-mode={mode}>
              {mode === "unset" ? t("sw.mode.hidden") : String(reading ?? found ?? t(pg && valid ? "sw.mode.waiting" : "sw.mode.required"))}
            </span>}
          {(different || !advanced && collecting && editable) && <div className="sw-difference">
            {different && <button className="sw-link" onClick={() => setValue(String(reading))}>
              {t("sw.mode.use", { value: String(reading) })}
            </button>}
            {!advanced && collecting && editable &&
              <button className="sw-link sw-revert" aria-label={t("sw.revertField", { field: label })}
                onClick={() => changeMode(key, "auto")}>{t("sw.revert")}</button>}
          </div>}
        </div>;
      })}
      </div>
      {(!service || pg) && <button className="sw-link sw-advanced" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>
        {t("sw.advanced")}<Glyph name="next" />
      </button>}
    </>}
    <div className="sw-grid">
      {fieldsFor(id).filter(def => !def.selectable).map(def => {
        const reading = collectedValue(node, def, id);
        return <label className="sw-field" key={def.key}>
          {def.label === "Version" ? t("sw.version") : fieldHint(t, def)}
          <input className="nf-input" value={draft.fields[def.key]}
            placeholder={reading == null ? undefined : t("sw.mode.collected", { value: reading })} onChange={e =>
            edit({ fields: { ...draft.fields, [def.key]: e.target.value } })} />
        </label>;
      })}
    </div>
    <label className="sw-field">{t("sw.memo")}
      <textarea className="nf-input" rows={3} value={draft.memo} onChange={e => edit({ memo: e.target.value })} />
    </label>
    {creating ? <div className="sw-new-summary">
      <span>{t("sw.providedBy")}<b>{node.name}</b></span>
      <button type="button" className="sw-link" onClick={() => setTab("monitor")}>
        {t(monitor ? "sw.monitor" : "sw.off")}<Glyph name="next" />
      </button>
    </div> : <section className="sw-section">
      <h3>{t("sw.details")}</h3>
      <div className="ic-row"><span>{t(service ? "sw.providedBy" : "sw.location")}</span><NodeIcon node={node} size={20} />{node.name}</div>
      {(service || custom) && !registered && !monitor && <p className="sw-hint">{t("sw.manualService")}</p>}
      {item.entries.map(def => !isWidget(def) && def.source !== "manual" && !def.selectable ?
        <div key={def.key} className="ic-row"><span>{fieldHint(t, def)}</span>
          {String(fieldValue(node, def, id) ?? "—")}</div> : null)}
    </section>}
  </>;
  const connection = <>
    {mcp && <div className="sw-field">{t("mcpServer.transport")}
      <Dropdown value={mcp.transport} ariaLabel={t("mcpServer.transport")} options={mcpTransports.map(value => ({ value, label: transportNames[value] }))}
        onChange={value => edit({ custom: { ...custom, mcp: { ...mcp, transport: value as McpServer["transport"] } },
          ...(value === "stdio" && { monitor: false }) })} />
    </div>}
    {stdio && <><p className="sw-hint">{t("mcpServer.stdio")}</p>{about(t("mcpServer.client"), "client", 80)}{toolCount}</>}
    {!mcp && protocols.length > 1 && <div className="sw-field">{t("sw.protocol")}
      <Dropdown value={type} ariaLabel={t("sw.protocol")} options={protocols.map(value =>
        ({ value, label: checkName(value) }))}
        onChange={selectProtocol} />
    </div>}
    {stdio ? null : pg ? <>
      {address && <div className="sw-row sw-address"><code>{address}</code></div>}
      {runtime}
      {!valid && target && <button className="sw-link sw-open" onClick={() => selectProtocol("postgresql")}>{t("pg.rebind")}</button>}
    </> : ownApi ? <>{field(t("sw.address"), "url")}{!mcp && <ProgramHint type={type} />}</> : type === "http" ? <>{field("URL", "url")}{field(t("sw.expect"), "expect")}</> :
      type === "k8s" ? field(t("infraChange.names.k8s_namespace", { defaultValue: "Namespace" }), "namespace") :
      type === "proxmox" ? <>{field(t("sw.pve"), "pve")}{field(t("sw.host"), "host")}</> :
      <div className="sw-host">{field(t("sw.host"), "host")}{field(t("sw.port"), "port")}</div>}
    {!pg && !stdio && <div className="sw-test">
      <button type="button" className="nf-btn" disabled={!valid || test === "running"} onClick={tryConnection}>
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor"><path d="M4 2l9 6-9 6Z"/></svg>
        {t("sw.test", { type: protocol })}
      </button>
      <span role="status" data-status={test && test !== "running" ? test.status : ""}>
        {test === "running" ? t("sw.running") : test?.observed?.mcp ? (read?.auth ? checkMessage(t, test.message) : t("status.ok")) + " · " + test.latencyMs + " ms"
          : test ? resultLabel(test) + (test.message ? " · " + checkMessage(t, test.message) : "") : ""}
      </span>
    </div>}
    {mcp && !stdio && <>
      {read ? !read.auth && <div className="sw-pg-stats">
        {read.tools !== undefined && <span>{t("mcpServer.toolsShort")} <b>{t("mcpServer.toolsUnit", { count: read.tools })}</b></span>}
        {read.spec && <span>{t("mcpServer.spec")} <b>{read.spec}</b></span>}
        <span>{t("mcpServer.auth")} <b>{t("mcpServer.authNone")}</b></span>
      </div> : <ProgramHint type={type} />}
      {(read?.auth || !read && mcp.tools !== undefined) && <><p className="sw-hint">{t("mcpServer.login")}</p>{toolCount}</>}
    </>}
    {!pg && !stdio && !valid && (monitor || changedTarget) && <p className="sw-hint">{t(ownApi ? "sw.invalidAddress" : "sw.invalid")}</p>}
    {(!stdio || !!linked.length) && <section className="sw-section">
      <div className="sw-row">
        <h3>{t(id === "postgresql" ? "sw.clientsDb" : "sw.clients")}</h3>
        <button type="button" className="sw-link" aria-expanded={manage} onClick={() => setManage(!manage)}>
          {t(manage ? "sw.done" : "sw.manage")}<Glyph name={manage ? "check" : "next"} />
        </button>
      </div>
      {(manage ? incoming : linked).map(edge => {
        const source = NODES[edge.sourceId];
        const selected = draft.edgeIds.includes(edge.id);
        return <label key={edge.id} className="sw-edge">
          {manage && <input type="checkbox" checked={selected} aria-label={source.name} onChange={() => edit({
            edgeIds: selected ? draft.edgeIds.filter(e => e !== edge.id) : [...draft.edgeIds, edge.id],
          })} />}
          <span><NodeIcon node={source} size={21} /><span>{source.name}
            <small>{t("infraChange.names." + source.type, { defaultValue: String(source.type) })} · {t("edgeActions.relation." + edge.type, { defaultValue: edge.type })}</small>
          </span></span>
          <Glyph name="arrow" /><span>{icon(id, 18)}{item.name}</span>
        </label>;
      })}
      {!(manage ? incoming : linked).length && <p className="sw-empty">{t(incoming.length ? "sw.noLinks" : "sw.noEdges")}</p>}
      <p className="sw-hint">{t(manage ? "sw.assign" : "sw.access")}</p>
    </section>}
  </>;
  const monitoring = stdio ? <p className="sw-hint">{t("mcpServer.stdio")}</p> : <>
    <div className="sw-row"><h3>{t("sw.check", { type: protocol })}</h3>
      <button type="button" className="sw-switch" role="switch" aria-checked={monitor} aria-label={t("sw.monitor")}
        onClick={() => edit({ monitor: !monitor })}><span /></button>
    </div>
    <div className="sw-row sw-address">
      <code>{address || t("sw.noTarget")}</code>
      <button type="button" className="sw-link" onClick={() => setTab("connection")}>{t("sw.edit")}<Glyph name="next" /></button>
    </div>
    {monitor && <>
      <div className="sw-grid">
        <div className="sw-field">{t("sw.interval")}
          <Dropdown ariaLabel={t("sw.interval")} value={String(draft.interval)}
            options={Array.from(new Set([0, sweep * 2, sweep * 5, sweep * 10, draft.interval])).map(ms =>
              ({ value: String(ms), label: periodLabel(ms || sweep) }))}
            onChange={v => edit({ interval: Number(v) })} />
        </div>
        <div className="sw-field">{t("sw.threshold")}
          <Dropdown ariaLabel={t("sw.threshold")} value={String(draft.threshold)}
            options={Array.from(new Set([1, 2, 3, 5, draft.threshold])).map(n =>
              ({ value: String(n), label: t("sw.attempts", { count: n }) }))}
            onChange={v => edit({ threshold: Number(v) })} />
        </div>
      </div>
      <FreshnessField value={draft.freshness} interval={draft.interval} onChange={freshness => edit({ freshness })} />
      {type === "tcp" && <p className="sw-hint">{t("sw.tcp")}</p>}
      {paused && <p className="sw-hint">{t(node.meta.maintenance ? "sw.maintenance" : "sw.paused")}</p>}
      <section className="sw-section">
        <div className="sw-row"><h3>{t("sw.latest")}</h3>
          {!changedTarget && (assessment && assessment.reason !== "result"
            ? <span data-status={assessment.status}>{t("health." + assessment.reason)}</span>
            : health && <span data-status={health.status}>{resultLabel(health)}</span>)}
        </div>
        {health && !changedTarget ? <>
          <p className="sw-hint">{assessment && assessment.reason !== "result" && t("health.last", { state: t("status." + health.status) }) + " · "}
            {new Date(health.lastCheckedAt).toLocaleString(i18n.language)} {checkMessage(t, health.message)}</p>
          {!!health.samples?.length && <><div className="sw-samples">
            {health.samples.map(s => {
              const label = new Date(s.at).toLocaleString(i18n.language) + " · " + t("status." + s.status);
              return <span key={s.at} role="img" aria-label={label} title={label} data-status={s.status} />;
            })}
          </div><p className="sw-history">{t("sw.history", { count: health.samples.length })}</p></>}
        </> : <p className="sw-hint">{t("sw.noSamples")}</p>}
      </section>
    </>}
    {!monitor && <p className="sw-hint">{t(initial.monitor ? "sw.stopHint" : "sw.off")}</p>}
  </>;

  function dismiss() {
    if (busy) return;
    if (prompt) setPrompt(null);
    else if (manage && tab === "connection") setManage(false);
    else if (review && small() && !changed) back();
    else if (query && !changed) setQuery("");
    else leave(onClose);
  }

  return createPortal(
    <div className="gallery-overlay ic-overlay sw-overlay" onClick={e => {
      if (e.target === e.currentTarget && !prompt) leave(onClose);
    }} onKeyDown={e => {
      if (e.key !== "Escape" || e.defaultPrevented || e.nativeEvent.isComposing || prompt) return;
      e.stopPropagation();
      e.preventDefault();
      dismiss();
    }}>
      <DismissOnBack dismiss={dismiss} unsaved={changed || busy} />
      <div className="ic-panel" role="dialog" aria-modal="true" aria-label={title} data-review={review} tabIndex={-1} ref={panel}>
        <header className="ic-head">
          {review && <button className="ic-icon ic-mobile" aria-label={t("action.back")} disabled={busy} onClick={back}><Glyph name="back" /></button>}
          <h2>{title}</h2><b><NodeIcon node={node} size={22} />{node.name}</b>
          <button className="ic-icon" disabled={busy} aria-label={t("action.close")} onClick={() => leave(onClose)}><Glyph name="close" /></button>
        </header>
        <div className="ic-body">
          <section className="ic-list">
            <label className="ic-search"><Glyph name="search" />
              <input type="search" aria-label={t("sw.search")} placeholder={t("sw.search")} ref={search} value={query}
                onChange={e => setQuery(e.target.value)} />
            </label>
            <div className="ic-options" data-empty={empty}>
              {empty && <div className="sw-no-match">
                <strong>{t("sw.notFound")}</strong>
                <span>{t("sw.suggest", { name: node.name })}</span>
              </div>}
              {customAllowed(node.type) && !exact && <button type="button" className="sw-direct" disabled={busy}
                aria-pressed={creating && !mcp && !query.trim()} onClick={() => choose(creating && !mcp && !query.trim() ? id : newProgramId())}>
                <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
                  <path d="M3 10h14M10 3v14" stroke="currentColor" strokeWidth="1.6" />
                </svg>
                <span>{query.trim() ? t("sw.directQuery", { name: query.trim() }) : t("sw.direct")}</span>
                <Glyph name="next" />
              </button>}
              {[...groups].map(([label, keys]) => <section key={label}>
                <h3>{label} · {keys.length}</h3>
                {keys.map(key => {
                  const on = key === MCP ? creating && !!mcp : key === id;
                  return <button type="button" key={key} disabled={busy} data-software={key}
                    aria-pressed={on} onClick={() => key === MCP && !on ? choose(newProgramId(), newMcp(byName(MCP), node)) : choose(on ? id : key)}>
                    {icon(key)}<span>{byName(key)}</span>
                    {on && changed && <small>{t("sw.unsaved")}</small>}
                    {on ? <Glyph name="check" /> : <span className="ic-mobile"><Glyph name="next" /></span>}
                  </button>;
                })}
              </section>)}
            </div>
          </section>
          <section className="ic-review">
            <div className="sw-product">
              {icon(id, 30)}<h3 title={item.name}>{creating && tab !== "basic" && custom.name.trim() || item.name}</h3>
              {custom && (mcp ? registered && item.name !== t("mcpServer.name") : true) && <small>{t(mcp ? "mcpServer.name" : "sw.custom")}</small>}
              {registered && <><small>{t("sw.groups.registered")}</small>
                <button type="button" className="ic-icon" title={t("sw.remove")} aria-label={t("sw.remove")}
                  disabled={busy || stale} onClick={() => setPrompt("remove")}>
                  <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
                    <path d="M3 5h14M8 5V3h4v2M5 5l1 12h8l1-12M8.5 8v6m3-6v6" />
                  </svg>
                </button></>}
            </div>
            <div role="tablist" className="sw-tabs" aria-label={item.name}>
              {tabs.map((k, i) => <button type="button" role="tab" id={"sw-tab-" + k} key={k} aria-selected={tab === k}
                aria-controls="sw-content" tabIndex={tab === k ? 0 : -1} onClick={() => setTab(k)}
                onKeyDown={e => {
                  if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
                  e.preventDefault();
                  const next = tabs[(i + (e.key === "ArrowRight" ? 1 : 2)) % 3];
                  setTab(next);
                  document.getElementById("sw-tab-" + next)?.focus();
                }}>{t("sw." + k)}</button>)}
            </div>
            <div className="sw-content" id="sw-content" role="tabpanel" key={tab + id} inert={busy} aria-labelledby={"sw-tab-" + tab}>
              {tab === "basic" ? basic : tab === "connection" ? connection : monitoring}
            </div>
            {initial.monitor && monitor && changedTarget && <p className="sw-hint sw-reset">{t("sw.reset")}</p>}
            {historyHint && <p className="sw-hint">{t(historyHint)}</p>}
            {invalidName && tab !== "basic" && <p className="nf-error" role="alert">
              {t(duplicateName ? "sw.duplicateName" : invalidRepo ? "mcpServer.repoLogin" : "sw.requireName")}</p>}
            {conflict && <p className="nf-error" role="alert">{t("sw.duplicateCheck", {
              name: conflict === "infra" ? t("sw.baseCheck") : byName(conflict),
            })}</p>}
            {(failed || stale) && <p className="nf-error" role="alert">{t(stale ? "sw.stale" : failed!)}</p>}
          </section>
        </div>
        <footer className="ic-foot">
          <span className="ic-desktop">{monitor ? protocol + " · " + (paused ? t("sw.idle") : periodLabel(interval)) : t("sw.off")}</span>
          <button className="nf-btn" disabled={busy} onClick={() => leave(onClose)}>{t("action.cancel")}</button>
          <button className="nf-btn nf-btn--primary" onClick={() => save()}
            disabled={busy || stale || (registered && !changed) || (invalidName ? tab === "basic" : (!!conflict || needsFix) && tab === "connection")}>
            {t(busy ? "action.saving" : invalidName && tab !== "basic" ? "sw.basic" : needsFix || conflict ? "sw.edit" : registered ? "sw.save" : "sw.add")}
          </button>
        </footer>
      </div>
      {prompt && <Confirm title={t("sw." + prompt)} message={t("sw." + prompt + "Hint", { name: item.name }) +
        (prompt === "remove" && initial.edgeIds.length ? space + t("sw.unlink", { count: initial.edgeIds.length }) : "") +
        (prompt === "remove" ? space + t(removalHint(node, [id])) : "")}
        busy={busy} cancel={() => setPrompt(null)} accept={() => {
          if (prompt === "discard") {
            setPrompt(null);
            pending.current();
          } else void save(prompt === "remove");
        }} />}
    </div>, document.body,
  );
}
