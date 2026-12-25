import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useDorack } from "@/lib/data-source/DorackData";
import { removalHint } from "@/lib/history";
import type { ApiNode } from "@/lib/data-source/api";
import { iconForNode, kindLabelForType } from "@/lib/icon-map";
import { NodeIcon } from "@/components/icons/NodeIcon";
import { DorackNode } from "@/features/topology-flow/DorackNode";
import { CardIcon } from "./CardGallery";
import {
  INFRA_META, program, TYPE_DETAIL, TYPE_ALIAS, canonicalType, isWidget,
  keepCompatibleSoftware, softwareIds, type FieldDef,
} from "./node-detail-schema";
import "./InfraTypeDialog.css";
import { serviceSoftwareError, serviceType } from "../../../../api/src/lib/service-software";

const categories = ["Compute", "Kubernetes", "Network", "Storage", "External", "Other"];
const paths = {
  search: "M17 17l4 4 M18 10.5a7.5 7.5 0 1 0-15 0 7.5 7.5 0 1 0 15 0",
  close: "M5 5l14 14M19 5L5 19",
  back: "M15 5l-7 7 7 7",
  next: "M9 5l7 7-7 7",
  arrow: "M3 12h18m-7-7 7 7-7 7",
  check: "M4 12l5 5L20 6",
  auto: "M22 5v5h-5M2 19v-5h5M4 9a8.5 8.5 0 0 1 14-3l4 4M2 14l4 4a8.5 8.5 0 0 0 14-3",
  warning: "M10.3 4a2 2 0 0 1 3.4 0l8 14a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3zM12 9v5m0 3v.1",
};

export function Glyph({ name }: { name: keyof typeof paths }) {
  return <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}

type InfraNode = ApiNode & {
  meta: {
    manual?: { ip?: string };
    iconKind?: string;
    probe?: { type?: string };
    softwareProbes?: Record<string, { type?: string }>;
    softwareSettings?: Record<string, unknown>;
  };
};

type Props = {
  node: InfraNode;
  onClose: () => void;
  showMonitoring?: boolean;
  children?: ReactNode;
};

export function InfraTypeDialog({ node, onClose, showMonitoring = false, children }: Props) {
  const { t, i18n } = useTranslation();
  const { NODES, EDGES, updateNode } = useDorack();
  const current = canonicalType(node.type) ?? node.type;
  const [pick, setPick] = useState(current);
  const [query, setQuery] = useState("");
  const [review, setReview] = useState(showMonitoring);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const confirmBox = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const mobile = () => window.matchMedia("(max-width: 759px)").matches;
  const same = current === pick;
  const parent = node.parentId ? NODES[node.parentId] : null;
  const links = EDGES.filter(e => e.type !== "contains" && (
    (e.sourceId === node.id && NODES[e.targetId]) || (e.targetId === node.id && NODES[e.sourceId])
  )).length;

  // Derive the preview and the PATCH from exactly the same compatibility result.
  const installed = softwareIds(node);
  const kept = same ? installed : keepCompatibleSoftware(node, pick);
  const removed = installed.filter(id => !kept.includes(id));
  const programs = (ids: string[]) => ids.map(id => program(node, id)?.name ?? id).join(", ");
  const probes = node.meta.softwareProbes ?? {};
  // Preview the same pruning as mergeNodeMeta. A credentialed check cannot
  // silently become a TCP check or be carried over to an unsupported type.
  const retained = (values: Record<string, unknown> = {}) =>
    Object.fromEntries(Object.entries(values).filter(([id]) => kept.includes(id)));
  const incompatible = !same && serviceType(pick) && serviceSoftwareError(pick, {
    ...node.meta, software: kept, softwareProbes: retained(probes), softwareSettings: retained(node.meta.softwareSettings),
  });
  const checks = (ids: string[]) => ids.flatMap(id => {
    const type = probes[id]?.type;
    return type ? [programs([id]) + " " + type.toUpperCase()] : [];
  });
  const keptChecks = checks(kept);
  if (node.meta.probe?.type) keptChecks.unshift(node.meta.probe.type.toUpperCase());
  const removedChecks = Object.keys(probes).filter(id => !kept.includes(id));
  const loss = !same && (removed.length > 0 || removedChecks.length > 0);
  // A live inventory refresh must never silently expand an open confirmation.
  const change = JSON.stringify([node.editVersion, current, pick, removed, removedChecks, checks(removedChecks)]);
  const confirm = confirming === change;
  const name = (id: string) => t(`infraChange.names.${id}`, { defaultValue: INFRA_META[id]?.name ?? id });
  const category = (key: string) => t(`infraChange.groups.${key}`, { defaultValue: key });
  const description = (id: string, lng?: string) => t(`infraChange.descriptions.${id}`, { defaultValue: "", lng });
  const icon = (id: string, size = 24) => (
    <CardIcon mode="infra" id={id} currentNode={{ type: current, meta: node.meta }} size={size} />
  );
  const types = Object.keys(INFRA_META);
  if (current && !types.includes(current)) types.push(current);
  const results = types.filter(id => {
    const meta = INFRA_META[id];
    const aliases = Object.keys(TYPE_ALIAS).filter(alias => TYPE_ALIAS[alias] === id);
    return [id, name(id), meta?.name, kindLabelForType(id), category(meta?.category ?? "Other"),
      meta?.category, description(id), description(id, "en"), ...aliases]
      .join(" ").toLowerCase().includes(query.trim().toLowerCase());
  });
  const fields = TYPE_DETAIL[pick]?.filter((entry): entry is FieldDef => !isWidget(entry)) ?? [];

  // The search also finds the English words.
  useEffect(() => { void i18n.loadLanguages("en"); }, [i18n]);

  useLayoutEffect(() => {
    const trigger = document.activeElement as HTMLElement | null;
    const root = document.getElementById("root");
    const wasInert = root?.inert;
    if (root) root.inert = true;
    if (mobile() || showMonitoring) panel.current?.focus();
    else search.current?.focus();
    return () => {
      if (root) root.inert = !!wasInert;
      trigger?.focus({ preventScroll: true });
    };
  }, [showMonitoring]);

  useLayoutEffect(() => {
    const box = confirmBox.current;
    if (!box || !confirm) {
      setConfirming(null);
      return;
    }
    box.showModal();
    return () => box.close();
  }, [confirm]);

  function select(id: string) {
    setPick(id);
    setReview(true);
    setError(false);
    if (mobile()) panel.current?.focus();
  }
  function back() {
    setReview(false);
    requestAnimationFrame(() => {
      const active = panel.current?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
      (active ?? search.current)?.focus();
    });
  }
  async function apply() {
    if (saving || same || !pick || incompatible) return;
    if (loss && !confirm) {
      setConfirming(change);
      return;
    }
    setSaving(true);
    setError(false);
    try {
      await updateNode(node.id, { type: pick, meta: { iconKind: null, software: kept.length ? kept : null } });
      onClose();
    } catch {
      setSaving(false);
      setConfirming(null);
      setError(true);
    }
  }

  const pair = (
    <div className="ic-pair">
      <span>{icon(current)}{name(current)}</span><Glyph name="arrow" /><strong>{icon(pick)}{name(pick)}</strong>
    </div>
  );
  const warning = (
    <div className="ic-note ic-warning">
      <Glyph name="warning" />
      <div>
        <strong>{t("infraChange.remove", { names: programs([...new Set([...removed, ...removedChecks])]) })}</strong>
        <p>{removedChecks.length
          ? t("infraChange.deleteChecks", { checks: checks(removedChecks).join(", ") || programs(removedChecks) })
          : t("infraChange.unregister")}</p>
          {removed.some(id => node.meta.softwareSettings?.[id]) && <p>{t("sw.profileLoss")}</p>}
      </div>
    </div>
  );
  const close = <button type="button" className="ic-icon" aria-label={t("action.close")} disabled={saving} onClick={onClose}><Glyph name="close" /></button>;

  return createPortal(
    <div className="gallery-overlay ic-overlay" onClick={e => {
      if (e.target === e.currentTarget && !saving && !confirm) onClose();
    }} onKeyDown={e => {
      if (e.key !== "Escape" || e.defaultPrevented || e.nativeEvent.isComposing) return;
      e.stopPropagation();
      e.preventDefault();
      if (saving) return;
      if (confirm) setConfirming(null);
      else if (review && mobile()) back();
      else if (query) setQuery("");
      else onClose();
    }}>
      <div className="ic-panel" data-review={review} ref={panel} role="dialog" aria-modal="true"
        aria-labelledby="ic-title" tabIndex={-1}>
        <header className="ic-head">
          {review && <button type="button" className="ic-icon ic-mobile" aria-label={t("action.back")} disabled={saving} onClick={back}><Glyph name="back" /></button>}
          <h2 id="ic-title">
            <span className={review ? "ic-desktop" : ""}>{t("infraChange.title")}</span>
            {review && <span className="ic-mobile">{t("infraChange.review")}</span>}
          </h2>
          <b title={node.name}>{node.name}</b>
          {node.meta.manual?.ip && <code className="ic-desktop">{node.meta.manual.ip}</code>}
          {close}
        </header>
        <div className="ic-body">
          <section className="ic-list">
            <label className="ic-search">
              <Glyph name="search" />
              <input type="search" ref={search} placeholder={t("infraChange.search")} aria-label={t("infraChange.search")}
                value={query} onChange={e => setQuery(e.target.value)} disabled={saving}
                onKeyDown={e => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing && results.length === 1) select(results[0]);
                }} />
            </label>
            <div className="ic-options">
              {!results.length && <p>{t("nd.galleryNoMatch")}</p>}
              {categories.map(group => {
                const ids = results.filter(id => (INFRA_META[id]?.category ?? "Other") === group);
                return ids.length > 0 && <section key={group}>
                  <h3>{category(group)}</h3>
                  {ids.map(id => (
                    <button key={id} type="button" data-type={id} aria-pressed={pick === id}
                      disabled={saving} onClick={() => select(id)}>
                      {icon(id)}<span>{name(id)}</span>
                      {id === current && <small>{t("infraChange.current")}</small>}
                      {pick === id ? <Glyph name="check" /> : <span className="ic-mobile"><Glyph name="next" /></span>}
                    </button>
                  ))}
                </section>;
              })}
            </div>
          </section>
          <section className="ic-review" key={pick}>
            <div className="ic-desktop ic-hero">{icon(pick, 36)}<h3>{name(pick)}</h3><code>{kindLabelForType(pick)}</code></div>
            <div className="ic-mobile">{same ? <strong>{name(pick)}</strong> : pair}</div>
            <p className="ic-description">{description(pick)}</p>
            {same && children && <details open={showMonitoring} className="ic-monitor">
              <summary>{t("nd.galleryMonitoring")}</summary>{children}
            </details>}
            <div className="ic-preview">
              <DorackNode preview selected={false} data={{
                kind: pick, name: node.name, software: kept, meta: { ...node.meta, software: kept },
                iconKind: iconForNode({ type: pick, meta: { ...node.meta, software: kept, ...(!same && { iconKind: null }) } }),
                currentHealth: same ? node.currentHealth : undefined,
                tags: node.tags, status: node.status, monitored: node.monitored, maintenance: !!node.meta.maintenance,
              }} />
            </div>
            <div className="ic-impact">
              <h3>{t("infraChange.impact")}</h3>
              <dl>
                <dt>{t("infraChange.parent")}</dt>
                <dd>{parent ? <><NodeIcon node={parent} size={20} />{parent.name}</> : t("infraChange.none")}</dd>
                <dt>{t("infraChange.links")}</dt><dd>{t("infraChange.linkCount", { count: links })}</dd>
                <dt>{t("infraChange.software")}</dt><dd>{programs(kept) || t("infraChange.none")}</dd>
                <dt>{t("infraChange.checks")}</dt><dd>{keptChecks.join(", ") || t("infraChange.none")}</dd>
              </dl>
            </div>
            {incompatible ? <p role="alert" className="nf-error">{t("sw.incompatible")}</p> : loss ? warning : <div className="ic-note ic-safe"><Glyph name="check" />
              {t(same ? "infraChange.unchanged" : "infraChange.keep")}
            </div>}
            {!same && node.meta.iconKind && <p className="ic-reset">{t("infraChange.reset")}</p>}
            {fields.length > 0 && <details>
              <summary>{t("nd.galleryFields")}</summary>
              {fields.map(field => <div className="gallery-field" key={field.key}>
                <span>{field.label}</span><span>{field.hint ? t("field.hint." + field.hint) : field.source}</span>
              </div>)}
            </details>}
          </section>
        </div>
        {error && <div role="alert" className="nf-error">{t("infraChange.failed")}</div>}
        <footer className="ic-foot">
          {!same && <div className="ic-desktop">{pair}</div>}
          <button type="button" className="nf-btn" disabled={saving} onClick={onClose}>{t("action.cancel")}</button>
          <button type="button" className="nf-btn nf-btn--primary" disabled={saving || same || !!incompatible} onClick={apply}>
            {t(saving ? "action.saving" : "infraChange.apply")}
          </button>
        </footer>
      </div>
      {confirm && <dialog className="ic-confirm" ref={confirmBox} aria-labelledby="ic-confirm-title"
        onCancel={e => { e.preventDefault(); if (!saving) setConfirming(null); }}>
        <header className="ic-head">
          <h2 id="ic-confirm-title">{t("infraChange.confirm")}</h2>
          <button type="button" className="ic-icon" disabled={saving} aria-label={t("action.close")} onClick={() => setConfirming(null)}><Glyph name="close" /></button>
        </header>
        <div className="ic-confirm-body"><b>{node.name}</b>{pair}{warning}
          <span>{t(removalHint(node, [...removed, ...removedChecks]))}</span>
        </div>
        <footer className="ic-foot">
          <button type="button" className="nf-btn" disabled={saving} onClick={() => setConfirming(null)}>{t("infraChange.back")}</button>
          <button type="button" className="nf-btn nf-btn--danger" disabled={saving} onClick={apply}>
            {t(saving ? "action.saving" : "infraChange.commit")}
          </button>
        </footer>
      </dialog>}
    </div>, document.body,
  );
}
