import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useDetailGuard, type DetailGuard } from "./useDetailGuard";
import { Dropdown } from "@/components/Dropdown";
import { NodeIcon } from "@/components/icons/NodeIcon";
import { assigned, connectionPlan, relationTypes, type Connection, type EditSession } from "@/lib/connection";
import { useAuth } from "@/lib/auth/AuthProvider";
import { useDorack } from "@/lib/data-source/DorackData";
import type { ApiEdge, ApiNode } from "@/lib/data-source/api";
import { kindLabelForType } from "@/lib/icon-map";
import { CardIcon } from "./CardGallery";
import { program, softwareIds } from "./node-detail-schema";
import "./ConnectionEditor.css";

const paths = {
  next: "M9 6l6 6-6 6", back: "M20 12H4l7-7M4 12l7 7",
  arrow: "M4 12h16l-7-7m7 7-7 7", swap: "M3 7h17l-5-5M21 17H4l5 5",
  delete: "M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7",
  plus: "M12 4v16M4 12h16", jump: "M6 18 18 6M7 6h11v11",
};
function Icon({ name }: { name: keyof typeof paths }) {
  return <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}
const swName = (target: ApiNode) => (id: string) => program(target, id)?.name ?? id;

export function BindingLoss({ ids, target }: { ids: string[]; target: ApiNode }) {
  const { t } = useTranslation();
  if (!ids.length) return null;
  return <div className="cx-loss">
    <strong>{t("connection.loss", { count: ids.length })}</strong>
    {ids.map(key => <div key={key}>
      <CardIcon mode="software" softwareNode={target} id={key} size={21} />
      <span>{swName(target)(key)}<small>{target.name}</small></span>
      <small>{t("connection.detach")}</small>
    </div>)}
  </div>;
}

type Actions = {
  onEdit: (edge?: ApiEdge) => void;
  onDelete: (edge: ApiEdge) => void;
};

export function ConnectionList({ outgoing, incoming, onEdit, onDelete, onJump }: Actions & {
  outgoing: ApiEdge[]; incoming: ApiEdge[]; onJump: (id: string) => void;
}) {
  const { NODES } = useDorack();
  const { t } = useTranslation();
  const { canEdit } = useAuth();
  const group = (edges: ApiEdge[], out: boolean) => edges.length > 0 && <div className="cx-group">
    <h4>{t(out ? "topology.outgoing" : "topology.incoming")} <span>{edges.length}</span></h4>
    {edges.map(edge => {
      const other = NODES[out ? edge.targetId : edge.sourceId];
      const programs = assigned(NODES[edge.targetId], edge.id).map(swName(NODES[edge.targetId]));
      const detail = programs.length ? programs.join(", ") : kindLabelForType(other.type);
      return <div className="nd-rel cx-row" key={edge.id} data-edge={edge.id}>
        <button className="cx-edit" onClick={() => canEdit ? onEdit(edge) : onJump(other.id)}
          title={canEdit ? t("connection.edit") : t("connection.jump", { name: other.name })}>
          <NodeIcon node={other} size={24} />
          <span className="cx-name"><b title={other.name}>{other.name}</b><small title={detail}>{detail}</small></span>
          <small>{t("edgeActions.relation." + edge.type, { defaultValue: edge.type })}</small><Icon name="next" />
        </button>
        {canEdit && <><button className="cx-jump" aria-label={t("connection.jump", { name: other.name })}
          onClick={() => onJump(other.id)}><Icon name="jump" /></button>
        <button className="nd-rel-del" aria-label={t("edgeActions.delete")} onClick={() => onDelete(edge)}>
          <Icon name="delete" />
        </button></>}
      </div>;
    })}
  </div>;
  return <section className="nd-section cx-list">
    <div className="nd-section-h"><span>{t(canEdit ? "connection.manage" : "topology.links")}</span>
      {canEdit && <button className="nd-link-action nf-btn nf-btn--primary" disabled={Object.keys(NODES).length < 2}
        onClick={() => onEdit()}><Icon name="plus" />{t("topology.add")}</button>}
    </div>
    {!outgoing.length && !incoming.length && <p className="nd-empty">{t("topology.emptyLinks")}</p>}
    {group(outgoing, true)}{group(incoming, false)}
  </section>;
}

export function ConnectionEditor({ guard, session, onEdit, onDelete, onClose }: Actions & {
  guard: DetailGuard;
  session: EditSession; onClose: () => void;
}) {
  const { t } = useTranslation();
  const { EDGES, saveConnection } = useDorack();
  const { edge, nodeId, nodes } = session;
  const original = edge ? assigned(nodes[edge.targetId], edge.id) : [];
  const [draft, setDraft] = useState<Connection>(() => ({
    sourceId: edge?.sourceId ?? nodeId, targetId: edge?.targetId ?? session.targetId ?? "",
    type: edge?.type ?? session.type ?? "depends", software: original,
  }));
  const [screen, show] = useState<"form" | "nodes" | "programs" | "review">("form");
  const [selection, select] = useState<string[]>([]);
  const [query, search] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const { sourceId, targetId, type, software } = draft;
  const source = nodes[sourceId], target = nodes[targetId];
  const outgoing = sourceId === nodeId;
  const peer = outgoing ? target : source;
  const moved = edge && (sourceId !== edge.sourceId || targetId !== edge.targetId);
  const lost = original.filter(key => moved || !software.includes(key));
  const options = [...new Set([...softwareIds(target), ...(!moved ? original : [])])];
  const duplicate = EDGES.find(e => e.id !== edge?.id && e.type === type &&
    e.sourceId === sourceId && e.targetId === targetId);
  const same = edge && !moved && edge.type === type && original.length === software.length && !lost.length;
  const title = screen === "review" ? t("connection.review") : screen === "nodes"
    ? t(outgoing ? "connection.target" : "connection.source") : screen === "programs"
    ? t("connection.software") : edge ? t("connection.edit") : t("topology.add");
  const dirty = edge ? !same : sourceId !== nodeId || targetId !== (session.targetId ?? "") ||
    type !== (session.type ?? "depends") || software.length > 0;
  const picking = screen === "programs" &&
    (selection.length !== software.length || selection.some(key => !software.includes(key)));
  const { back, confirmation } = useDetailGuard(guard, {
    title: t(edge ? "connection.edit" : "topology.add"), dirty: !!dirty || picking, busy, close: onClose,
    stepBack: screen !== "form" && !failed && !picking ? () => show("form") : undefined,
    restoreFocus: () => scroll.current?.querySelector<HTMLButtonElement>(".cx-head button")?.focus(),
  });
  useEffect(() => {
    scroll.current?.scrollTo(0, 0);
  }, [screen]);
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !e.isComposing && !busy && !confirmation &&
          !document.querySelector('dialog[open], [role="listbox"], [role="dialog"], [role="menu"]')) {
        e.preventDefault();
        back();
      }
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [back, busy, confirmation]);

  function endpoints(sourceId: string, targetId: string) {
    const existing = edge && sourceId === edge.sourceId && targetId === edge.targetId;
    setDraft({ ...draft, sourceId, targetId, software: existing ? original : [] });
    show("form");
  }

  const save = async () => {
    if (duplicate) { onEdit(duplicate); return; }
    if (screen === "form" && (lost.length || moved)) { show("review"); return; }
    if (!source || !target || busy) return;
    setBusy(true);
    try {
      await saveConnection(connectionPlan(nodes, edge, draft));
      onClose();
    } catch {
      setFailed(true);
      setBusy(false);
    }
  };
  const relation = (key: string) => t("edgeActions.relation." + key, { defaultValue: key });
  const endpoint = (node: ApiNode | undefined, compact: boolean) => <span>
    {node && !compact && <NodeIcon node={node} size={23} />}
    <b title={node?.name}>{node?.name ?? t("connection.choose")}</b>
  </span>;
  const pair = (a: ApiNode, b: ApiNode, label?: string) => <div className="cx-pair">
    {label && <small>{label}</small>}
    {endpoint(a, !!label)}<Icon name="arrow" />{endpoint(b, !!label)}
  </div>;
  const explanation = source && target && t("connection.explain." + (relationTypes.includes(type) ? type : "other"),
    { source: source.name, target: target.name, relation: relation(type) });
  const candidates = screen !== "nodes" ? [] : Object.values(nodes).filter(n => n.id !== nodeId &&
    [n.name, n.id, n.type].some(value => value.toLowerCase().includes(query.toLowerCase().trim())));
  const submit = screen === "programs" ? t("connection.done") : duplicate ? t("connection.open")
    : !edge ? t("topology.add") : screen === "review" ? t("connection.apply") : t("connection.save");
  return <section className="cx-editor" aria-label={title}>
    {confirmation}
    <div className="cx-scroll" ref={scroll}>
      <div className="cx-head">
        <button aria-label={t("action.back")} onClick={back} disabled={busy}><Icon name="back" /></button>
        <strong>{title}</strong>
        {screen === "form" && <button className="cx-reverse" disabled={busy}
          onClick={() => endpoints(targetId, sourceId)}><Icon name="swap" />{t("connection.reverse")}</button>}
      </div>
      {screen === "nodes" && <>
        <input autoFocus type="search" value={query} aria-label={t("connection.search")}
          placeholder={t("connection.search")} onChange={e => search(e.target.value)} />
        {!candidates.length && <p>{t("connection.none")}</p>}
        {candidates.map(n => <button key={n.uid ?? n.id} className="cx-option" aria-pressed={peer?.id === n.id}
          onClick={() => peer?.id === n.id ? show("form") : outgoing ? endpoints(nodeId, n.id) : endpoints(n.id, nodeId)}>
          <NodeIcon node={n} size={24} /><span className="cx-name"><b>{n.name}</b><small>{n.id}</small></span>
          <small>{kindLabelForType(n.type)}</small>
        </button>)}
      </>}
      {screen === "form" && <>
        {pair(source, target)}
        <div className="cx-field">
          <span>{t(outgoing ? "connection.target" : "connection.source")}</span>
          <button className="cx-select" disabled={busy} onClick={() => { search(""); show("nodes"); }}>
            {peer && <NodeIcon node={peer} size={21} />}<span>{peer?.name ?? t("connection.choose")}</span>
            {peer && <small>{kindLabelForType(peer.type)}</small>}<Icon name="next" />
          </button>
        </div>
        <div className="cx-field">
          <span>{t("connection.type")}</span>
          <Dropdown ariaLabel={t("connection.type")} value={type} disabled={busy}
            options={[...new Set([...relationTypes, type])].map(key => ({ value: key, label: relation(key) }))}
            onChange={type => setDraft({ ...draft, type })} />
        </div>
        {duplicate ? <p role="status" className="cx-warning">{t("connection.duplicate", {
          source: source.name, target: target.name, relation: relation(type),
        })}</p> : target && <>
          <div className="cx-field">
            <span>{t("connection.software")}</span>
            <button className="cx-select" disabled={busy || !options.length}
              onClick={() => { select(software); show("programs"); }}>
              {!!software.length && <CardIcon mode="software" softwareNode={target} id={software[0]} size={20} />}
              <span>{software.length ? software.map(swName(target)).join(", ") : t("connection.nodeOnly")}</span>
              {options.length > 0 && <Icon name="next" />}
            </button>
          </div>
          {explanation && <p>{explanation}</p>}
        </>}
      </>}
      {screen === "programs" && <>
        {pair(source, target)}
        <div className="cx-sub"><b>{t("connection.installed", { name: target.name })}</b>
          <small>{t("connection.count", { count: selection.length })}</small></div>
        {options.map(key => <label className="cx-option" key={key}>
          <input type="checkbox" checked={selection.includes(key)} onChange={e =>
            select(e.target.checked ? [...selection, key] : selection.filter(id => id !== key))} />
          <CardIcon mode="software" softwareNode={target} id={key} size={20} />
          <span className="cx-name">{swName(target)(key)}</span>
          <small>{!moved && original.includes(key) ? t("connection.existing")
            : selection.includes(key) ? t("connection.pending") : ""}</small>
        </label>)}
        <p>{t("connection.help")}</p>
      </>}
      {screen === "review" && edge && <>
        <div className="cx-before">{pair(nodes[edge.sourceId], nodes[edge.targetId], t("connection.before"))}</div>
        <div className="cx-after">{pair(source, target, t("connection.after"))}</div>
        <p>{edge.type === type ? explanation : relation(edge.type) + " → " + relation(type)}</p>
        <BindingLoss ids={lost} target={nodes[edge.targetId]} />
        {lost.length > 0 && <p>{t("connection.safe")}</p>}
        {software.length > 0 && <p>{t("connection.selected", { name: target.name, list: software.map(swName(target)).join(", ") })}</p>}
        <p>{t("connection.undo")}</p>
      </>}
    </div>
    {failed && <p role="alert">{t("connection.failed")}</p>}
    <div className="cx-footer">
      {edge && screen === "form" && <button className="cx-delete" disabled={busy} onClick={() => onDelete(edge)}>
        <Icon name="delete" />{t("connection.delete")}</button>}
      <button className="nf-btn" disabled={busy} onClick={back}>{t("action.cancel")}</button>
      {screen !== "nodes" && <button className="nf-btn nf-btn--primary" disabled={busy || failed || !target || !source || (screen !== "programs" && !!same)}
        onClick={screen === "programs" ? () => { setDraft({ ...draft, software: selection }); show("form"); } : save}>
        {submit}</button>}
    </div>
  </section>;
}
