// What an AI proposed, for a person to look at: new nodes, changes, and the
// agents that are left to install. Opened from the notifications.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Gap } from "@/components/Gap";
import { useQueryClient } from "@tanstack/react-query";
import { NodeIcon } from "@/components/icons/NodeIcon";
import { Dropdown } from "@/components/Dropdown";
import { DismissOnBack } from "@/lib/DismissOnBack";
import { copyText } from "@/lib/copy-text";
import { useDorack } from "@/lib/data-source/DorackData";
import { iconForType } from "@/lib/icon-map";
import { clashOf, enteredIp, ipOf, isChecked, isIp, isServer, isText, sendsToken, takesIp, TYPES, type Edit } from "../../../../api/src/ai-nodes/rules";
import { PlacePicker } from "../node-form/PlacePicker";
import { fromNow } from "@/i18n/units";
import { CODE_LASTS_MS, useAgentSetup } from "../lab/agent";
import { InstallChoices, TimeLeft, useInstallCommand } from "../lab/AgentCheck";
import { CommandText } from "../lab/AgentUpdate";
import { INFRA_META } from "../lab/node-detail-schema";
import { Modal } from "../lab/RunbookControls";
import { aiChangesKey, aiRequests, decide, useAiChanges, type AiChange, type AiRequest, type Decision } from "./data";
import "../node-form/CreateNode.css";
import "./AiChanges.css";

const appName = (app: string, other: string) => app === "Local MCP" ? other : app;
function ago(at: number, language: string) {
  const minutes = Math.max(1, Math.round((Date.now() - at) / 60_000)), [count, unit] = minutes < 60 ? [minutes, "minute"] as const : minutes < 1440 ? [Math.round(minutes / 60), "hour"] as const : [Math.round(minutes / 1440), "day"] as const;
  return fromNow(language, -count, unit, {});
}
const Warning = ({ children }: { children: ReactNode }) => <p className="aic-warn"><svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
  <path d="M8.5 3.6a1.74 1.74 0 0 1 3 0l6.5 11.2a1.7 1.7 0 0 1-1.5 2.5h-13A1.7 1.7 0 0 1 2 14.8ZM10 7.7v3.6M10 14.2v.1" /></svg><span>{children}</span></p>;

function useTypeName() {
  const { t } = useTranslation();
  return (type: string) => t("infraChange.names." + type, { defaultValue: INFRA_META[type]?.name ?? type });
}

/** Sends one decision, and says so if somebody else was faster. */
function useDecision() {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  async function send(decision: Decision) {
    if (busy) return false;
    setBusy(true); setError("");
    try {
      await decide(decision);
      await Promise.all([client.invalidateQueries({ queryKey: aiChangesKey }), client.invalidateQueries({ queryKey: ["inventory"] })]);
      return true;
    } catch (err) {
      setError(err instanceof Error && err.message === "changed" ? "changed" : "failed");
      void client.invalidateQueries({ queryKey: aiChangesKey });
      return false;
    } finally { setBusy(false); }
  }
  return { busy, error, send };
}
type Buttons = { items: AiChange[]; chosen: number; ready: boolean; decision: ReturnType<typeof useDecision>; label: string; apply: () => void; onClose: () => void };
function Footer({ items, chosen, ready, decision, label, apply, onClose }: Buttons) {
  const { t } = useTranslation();
  const [sure, setSure] = useState(false);
  return <footer>
    <button className="rw-btn rw-danger rw-copy" data-testid="ai-reject" disabled={decision.busy} onClick={async () => {
      if (!sure) return setSure(true);
      if (await decision.send({ reject: items.map(item => item.id) })) onClose();
    }}>{t(sure ? "aiNodes.rejectSure" : "aiNodes.rejectAll")}</button>
    <button className="rw-btn" disabled={decision.busy} onClick={onClose}>{t("aiNodes.later")}</button>
    <button className="rw-btn rw-primary" data-testid="ai-apply" disabled={decision.busy || !chosen || !ready} onClick={apply}>{label}</button>
  </footer>;
}

// ── New nodes ────────────────────────────────────────────────────────
type Corrected = { on?: boolean; name?: string; type?: string; ip?: string; parent?: string | null };
function NewNodes({ request, onClose, onInstall }: { request: AiRequest; onClose: () => void; onInstall: (added: number) => void }) {
  const { t, i18n } = useTranslation();
  const { NODES } = useDorack();
  const typeName = useTypeName();
  const [corrected, setCorrected] = useState<Record<string, Corrected>>({});
  const [editing, setEditing] = useState<string | null>(null), [placing, setPlacing] = useState<string | null>(null);
  const [connect, setConnect] = useState(true);
  const decision = useDecision();
  const nodes = Object.values(NODES), byUid = new Map(nodes.map(node => [node.uid, node]));
  const fix = (id: string, patch: Corrected) => setCorrected({ ...corrected, [id]: { ...corrected[id], ...patch } });

  const rows = request.items.map(item => {
    const { change } = item, own = corrected[item.id] ?? {}, type = own.type ?? change.type!, name = own.name ?? change.name!, ip = takesIp(type) ? own.ip ?? change.ip ?? "" : "";
    // The AI may have named a place that it cannot see. Somebody who looks at this can.
    const named = change.place ? nodes.filter(node => node.name.trim().toLowerCase() === change.place!.trim().toLowerCase()) : [];
    const asked = change.parent ?? (named.length === 1 ? named[0].uid : null), parent = own.parent !== undefined ? own.parent : asked && byUid.has(asked) ? asked : null;
    const beside = own.parent === undefined && change.parentAt !== undefined ? request.items.find(other => other.request === item.request && other.position === change.parentAt) : undefined;
    const clash = clashOf({ name, ip }, nodes), valid = isText(name.trim(), 200) && (!ip.trim() || isIp(ip.trim()));
    return { item, type, name, ip, parent, beside, clash, valid, on: own.on ?? !clash, lost: own.parent === undefined && (change.place ? named.length !== 1 && change.place : asked && !byUid.has(asked) && change.name),
      moved: own.parent !== undefined || !!change.place || !!asked && !byUid.has(asked) };
  });
  const placeOf = (row: typeof rows[number]) => {
    const other = row.beside && rows.find(one => one.item === row.beside);
    return other?.on ? other.name : (row.parent && byUid.get(row.parent)?.name) || t("createNode.root");
  };
  const chosen = rows.filter(row => row.on), servers = chosen.some(row => isServer(row.type)), agents = servers && connect;
  async function apply() {
    const sent = await decision.send({ agents, reject: rows.filter(row => !row.on).map(row => row.item.id),
      apply: chosen.map(row => ({ id: row.item.id, set: { name: row.name.trim(), type: row.type, ip: row.ip.trim(), ...(row.moved && { parent: row.parent }) } })) });
    if (sent) { if (agents) onInstall(chosen.length); else onClose(); }
  }
  const row = rows.find(one => one.item.id === placing);
  if (row) return <Modal wide title={t("createNode.pickPlace")} onCancel={() => setPlacing(null)}>
    <PlacePicker current={row.parent ? byUid.get(row.parent)?.id ?? null : null} onPick={id => { fix(row.item.id, { parent: id === null ? null : NODES[id].uid }); setPlacing(null); }} />
    <footer><button className="rw-btn" onClick={() => setPlacing(null)}>{t("restricted.back")}</button></footer>
  </Modal>;
  return <Modal wide title={t("aiNodes.window.create")} onCancel={onClose}>
    <div className="aic" data-testid="ai-create">
      <p>{t("aiNodes.window.createIntro", { app: appName(request.app, t("ai.local")), ago: ago(request.at, i18n.language), count: rows.length })}<Gap />{t("aiNodes.window.unchosen")}</p>
      <ul className="aic-list">{rows.map(row => <li key={row.item.id} className={"aic-row" + (row.on ? "" : " aic-off")} data-name={row.item.name}>
        <input type="checkbox" checked={row.on} disabled={decision.busy} aria-label={row.name} onChange={() => fix(row.item.id, { on: !row.on })} />
        <NodeIcon kind={iconForType(row.type)} size={30} />
        <span className="aic-name"><b>{row.name}</b><small>{typeName(row.type)}<span className="aic-phone"> · {placeOf(row)}</span></small>{row.ip && <small className="aic-phone">{row.ip}</small>}</span>
        <span className="aic-place">{placeOf(row)}</span><span className="aic-ip">{row.ip}</span>
        <button className="aic-link" aria-expanded={editing === row.item.id} disabled={decision.busy} onClick={() => setEditing(editing === row.item.id ? null : row.item.id)}>{t(editing === row.item.id ? "aiNodes.window.editDone" : "aiNodes.window.edit")}</button>
        {!!row.item.change.tags?.length && <small className="aic-tags">{row.item.change.tags.join(" · ")}</small>}
        {row.clash && <Warning>{t("aiNodes.warn.same_" + row.clash.by, { name: row.clash.name })}</Warning>}
        {row.lost && <Warning>{t(row.item.change.place ? "aiNodes.warn.place" : "aiNodes.warn.placeGone", { place: row.item.change.place })}</Warning>}
        {editing === row.item.id && <div className="aic-edit">
          <label>{t("createNode.name")}<input value={row.name} disabled={decision.busy} aria-invalid={!isText(row.name.trim(), 200)} autoComplete="off" onChange={event => fix(row.item.id, { name: event.target.value })} /></label>
          <div><span>{t("createNode.type")}</span><Dropdown value={row.type} ariaLabel={t("createNode.type")} options={TYPES.map(type => ({ value: type, label: typeName(type) }))} onChange={type => fix(row.item.id, { type })} /></div>
          <div><span>{t("createNode.place")}</span><button className="aic-pick" onClick={() => setPlacing(row.item.id)}>{placeOf(row)}</button></div>
          {takesIp(row.type) && <label>{t("aiNodes.field.ip")}<input value={row.ip} disabled={decision.busy} aria-invalid={!!row.ip.trim() && !isIp(row.ip.trim())} autoCapitalize="none" autoComplete="off" spellCheck={false} onChange={event => fix(row.item.id, { ip: event.target.value })} /></label>}
        </div>}
      </li>)}</ul>
      {servers && <label className="aic-next"><input type="checkbox" checked={connect} disabled={decision.busy} onChange={event => setConnect(event.target.checked)} />
        <span>{t("aiNodes.window.connect")}<small>{t("aiNodes.window.connectHint")}</small></span></label>}
      {decision.error && <p role="alert" className="aic-error">{t("aiNodes.window." + decision.error)}</p>}
    </div>
    <Footer items={request.items} chosen={chosen.length} ready={chosen.every(row => row.valid)} decision={decision} apply={() => void apply()} onClose={onClose}
      label={t(agents ? "aiNodes.window.addConnect" : "aiNodes.window.add", { count: chosen.length })} />
  </Modal>;
}

// ── Changes ──────────────────────────────────────────────────────────
function Changes({ request, onClose }: { request: AiRequest; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { NODES, EDGES } = useDorack();
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const decision = useDecision();
  const nodes = Object.values(NODES), byUid = new Map(nodes.map(node => [node.uid, node]));
  const shown = useShown();
  const rows = request.items.map(item => {
    const node = item.uid ? byUid.get(item.uid) : undefined, { change, before } = item, remove = item.kind === "delete", warnings: string[] = [];
    const parent = node?.parentId ? NODES[node.parentId]?.uid ?? null : null, now: Edit = node ? { name: node.name, ip: enteredIp(node.meta), tags: node.tags, parent } : {};
    const fields = (["name", "parent", "ip", "tags"] as const).filter(field => field in change), stale = !node || fields.some(field => JSON.stringify(now[field] ?? null) !== JSON.stringify(before?.[field] ?? null));
    if (stale) warnings.push(t("aiNodes.warn.stale"));
    else if (remove) {
      const links = EDGES.filter(edge => edge.sourceId === node.id || edge.targetId === node.id).length, below = nodes.filter(other => other.parentId === node.id).length;
      if (isChecked(node.meta)) warnings.push(t("aiNodes.warn.check"));
      if (links) warnings.push(t("aiNodes.warn.links", { count: links }));
      if (below) warnings.push(t("aiNodes.warn.below", { count: below }));
      if (item.ends) warnings.push(t("aiNodes.warn.ends", { count: item.ends }));
    } else {
      const clash = clashOf({ name: change.name, ip: change.ip }, nodes, item.uid);
      if ("ip" in change && sendsToken(node.meta)) warnings.push(t("aiNodes.warn.token"));
      if (clash) warnings.push(t("aiNodes.warn.same_" + clash.by, { name: clash.name }));
    }
    return { item, node, fields, remove, stale, warnings, on: !stale && (picked[item.id] ?? !remove) };
  });
  const chosen = rows.filter(row => row.on);
  async function apply() {
    if (await decision.send({ apply: chosen.map(row => ({ id: row.item.id })), reject: rows.filter(row => !row.on).map(row => row.item.id) })) onClose();
  }
  return <Modal wide title={t("aiNodes.window.change")} onCancel={onClose}>
    <div className="aic" data-testid="ai-change">
      <p>{t("aiNodes.window.changeIntro", { app: appName(request.app, t("ai.local")), ago: ago(request.at, i18n.language), count: rows.length })}<Gap />{t("aiNodes.window.unchosen")}</p>
      <ul className="aic-list">{rows.map(row => <li key={row.item.id} className={"aic-row aic-change" + (row.on ? "" : " aic-off")} data-name={row.item.name}>
        <input type="checkbox" checked={row.on} disabled={decision.busy || row.stale} aria-label={row.item.name} onChange={() => setPicked({ ...picked, [row.item.id]: !row.on })} />
        {row.node ? <NodeIcon node={row.node} size={30} /> : <i />}
        <span className="aic-name"><b>{row.node?.name ?? row.item.name}</b><small>{row.remove ? t("aiNodes.field.delete") : row.fields.map(field => t("aiNodes.field." + field)).join(" · ")}</small></span>
        <span className="aic-diff">{row.remove ? t("aiNodes.window.toArchive") : row.fields.map(field => <span key={field}><s>{shown(field, row.item.before?.[field])}</s><i>→</i>{shown(field, row.item.change[field])}</span>)}</span>
        {!!row.warnings.length && <Warning>{row.warnings.join(" ")}</Warning>}
      </li>)}</ul>
      {decision.error && <p role="alert" className="aic-error">{t("aiNodes.window." + decision.error)}</p>}
    </div>
    <Footer items={request.items} chosen={chosen.length} ready decision={decision} apply={() => void apply()} onClose={onClose} label={t("aiNodes.window.apply", { count: chosen.length })} />
  </Modal>;
}
/** A value as somebody reads it. */
export function useShown(names: Record<string, string> = {}) {
  const { t } = useTranslation();
  const { NODES } = useDorack();
  const byUid = new Map(Object.values(NODES).map(node => [node.uid, node.name]));
  return (field: string, value: unknown) => {
    if (field === "parent") return value ? byUid.get(String(value)) ?? names[String(value)] ?? t("alerts.deleted") : t("createNode.root");
    return (Array.isArray(value) ? value.join(", ") : value as string | null | undefined) || t("aiNodes.field.none");
  };
}

// ── Agents ───────────────────────────────────────────────────────────
function Install({ item, open, onOpen, onConnected, onSkip, busy }: { item: AiChange; open: boolean; onOpen: () => void; onConnected: () => void; onSkip: () => void; busy: boolean }) {
  const { t } = useTranslation();
  const { NODES } = useDorack();
  const node = Object.values(NODES).find(one => one.uid === item.uid), setup = useAgentSetup(item.uid!, true), begun = useRef(false);
  const command = useInstallCommand(setup, item.change.os === "windows" ? "Windows" : node?.meta.manual?.os), [copied, setCopied] = useState("");
  const { agent, code, state } = setup, waiting = !!code && state === "waiting", parent = node?.parentId ? NODES[node.parentId]?.name : null;
  useEffect(() => { if (open && !begun.current) { begun.current = true; void setup.begin(); } }, [open]);
  const connected = !!agent;
  useEffect(() => { if (connected) onConnected(); }, [connected]);
  const renew = () => { setCopied(""); void setup.renew(); };
  return <li className="aic-server" data-name={item.name} data-state={connected ? "connected" : waiting ? "waiting" : state}>
    <div>{node ? <NodeIcon node={node} size={30} /> : <i />}
      <span className="aic-name"><b>{node?.name ?? item.name}</b><small>{[parent, ipOf(node?.meta)].filter(Boolean).join(" · ")}</small></span>
      <span className="aic-state">{connected ? <><i className="aic-ok" />{[t("aiNodes.window.connected"), agent.host?.os].filter(Boolean).join(" · ")}</>
        : waiting ? <span>{t("agent.wait")} · <TimeLeft until={code.at + CODE_LASTS_MS} /></span>
        : !open && <button className="rw-btn" onClick={onOpen}>{t("agent.create")}</button>}</span></div>
    {open && !connected && <div className="aic-open">
      {waiting && command.text ? <>
        <div className="settings-seg" role="group" aria-label={t("agent.os")}>{[false, true].map(value => <button key={String(value)} type="button" aria-pressed={command.windows === value} className={"settings-seg-btn" + (command.windows === value ? " settings-seg-btn--on" : "")}
          onClick={() => { command.setWindows(value); setCopied(""); }}>{value ? "Windows" : "Linux"}</button>)}</div>
        <details><summary>{t("aiNodes.options")}</summary><InstallChoices command={command} changed={() => setCopied("")} /></details>
        <p>{t(command.windows ? "agent.runWindows" : "agent.run", { name: node?.name ?? item.name })}</p>
        <pre tabIndex={0} aria-label={t("agent.command")}><CommandText text={command.text} /></pre>
        <div className="aic-act"><button className="rw-btn rw-primary" onClick={async event => { try { await copyText(command.text!, event.currentTarget); setCopied("agent.copied"); } catch { setCopied("agent.copyFailed"); } }}>{t("agent.copy")}</button>
          <button className="rw-btn" disabled={setup.busy} onClick={renew}>{t("agent.renew")}</button>
          <button className="aic-link" disabled={busy} onClick={onSkip}>{t("aiNodes.window.skip")}</button><span role="status">{copied && t(copied)}</span></div>
      </> : <>
        {waiting ? <InstallChoices command={command} changed={() => setCopied("")} /> : state !== "none" && <p>{t("agent." + state)}</p>}
        <div className="aic-act">{!waiting && <button className="rw-btn" disabled={setup.busy} onClick={renew}>{t(setup.busy ? "agent.creating" : state === "none" ? "agent.create" : "agent.renew")}</button>}
          <button className="aic-link" disabled={busy} onClick={onSkip}>{t("aiNodes.window.skip")}</button></div>
      </>}
      {setup.failed && <p role="alert" className="aic-error">{t("agent.failed")}</p>}
    </div>}
  </li>;
}
function Agents({ items, added, onClose }: { items: AiChange[]; added: number; onClose: () => void }) {
  const { t } = useTranslation();
  // One that is connected leaves the list on the server, and stays in this one.
  const [kept, setKept] = useState<AiChange[]>([]), [skipped, setSkipped] = useState<string[]>([]), [done, setDone] = useState<string[]>([]), [picked, setPicked] = useState<string | null>(null);
  useEffect(() => { setKept(old => { const more = items.filter(item => !old.some(one => one.id === item.id)); return more.length ? [...old, ...more] : old; }); }, [items]);
  const rows = kept.filter(item => !skipped.includes(item.id)), open = picked && !done.includes(picked) && rows.some(item => item.id === picked) ? picked : rows.find(item => !done.includes(item.id))?.id;
  const decision = useDecision();
  return <Modal wide title={t("aiNodes.window.install")} onCancel={onClose}>
    <div className="aic" data-testid="ai-install">
      <p>{!!added && t("aiNodes.window.added", { count: added }) + " "}{t(rows.length && !open ? "aiNodes.window.allConnected" : "aiNodes.window.installIntro")}</p>
      <ul className="aic-list">{rows.map(item => <Install key={item.id} item={item} open={item.id === open} busy={decision.busy} onOpen={() => setPicked(item.id)} onConnected={() => setDone(old => [...old, item.id])}
        onSkip={async () => { if (await decision.send({ reject: [item.id] })) { setSkipped(old => [...old, item.id]); if (rows.length === 1) onClose(); } }} />)}</ul>
      {decision.error && <p role="alert" className="aic-error">{t("aiNodes.window." + decision.error)}</p>}
    </div>
    <footer>{!!open && <span className="aic-foot">{t("aiNodes.window.continue")}</span>}<button className="rw-btn" onClick={onClose}>{t("runbook.ui.close")}</button></footer>
  </Modal>;
}

export function AiChanges({ open, onClose }: { open: string; onClose: () => void }) {
  const { t } = useTranslation();
  const { data } = useAiChanges();
  const [added, setAdded] = useState(0);
  // What was there when it was opened stays until it is decided here, also while the list is read again.
  const requests = aiRequests(data?.open), key = added ? "install" : open, now = requests.find(request => request.key === key), last = useRef(now);
  if (now) last.current = now;
  const request = now ?? (last.current?.key === key ? last.current : undefined);
  return <><DismissOnBack dismiss={onClose} />
    {key === "install" ? <Agents items={now?.items ?? NOTHING} added={added} onClose={onClose} />
      : !request ? <Modal title={t("aiNodes.window.gone")} onCancel={onClose}><footer><button className="rw-btn" onClick={onClose}>{t("runbook.ui.close")}</button></footer></Modal>
      : request.type === "create" ? <NewNodes request={request} onClose={onClose} onInstall={setAdded} /> : <Changes request={request} onClose={onClose} />}</>;
}
const NOTHING: AiChange[] = [];
