// @ts-nocheck — Phase 4 marker (lab mockup migration).

// lab-detail.jsx — NodeDetail (sheet body / panel body).

import * as React from "react";
import { useState as useStateD, useEffect as useEffectD, useMemo as useMemoD, useRef as useRefD } from "react";
import { useTranslation } from "react-i18next";
import { useSorack } from "@/lib/data-source/SorackData";
import { useNow } from "@/lib/use-now";
import { NodeIcon } from "@/components/icons/NodeIcon";
import { GearIcon } from "@/components/icons/GearIcon";
import { ALL_ICON_KINDS, iconForNode, iconForType, kindLabelForType } from "@/lib/icon-map";
import { SOFTWARE, isWidget, fieldValue, loc, softwareField, humanizeKey, defaultProbeType as infraProbeType, softwareProbeType, infraEntries, softwareIds, softwareForInfra, PROBE_TYPES, allowedProbeTypesFor } from "./node-detail-schema";
import { descendantRows, subtreeState } from "@/lib/topology-collapse";
import { NamespaceTier } from "./NamespaceTier";
import { ConnectionEditor, ConnectionList } from "./ConnectionEditor";
import { FreshnessField } from "./FreshnessField";
import { inventoryTone, toneColor } from "@/lib/node-status";
import { canonicalType, program } from "./node-detail-schema";
import { customId, customOf } from "../../../../api/src/lib/custom-software";
import { newDuplicate, serviceType } from "../../../../api/src/lib/service-software";
import { Dropdown } from "@/components/Dropdown";
import { TagsEditor } from "./TagsEditor";
import { InfraTypeDialog } from "./InfraTypeDialog";
import { CardIcon } from "./CardGallery";
import { SoftwareDialog } from "./SoftwareDialog";

import { ConfirmDialog } from "@/features/node-form/NodeActions";

import { testProbe } from "@/lib/data-source/api";
import { slugify, uniqueSlug } from "@/lib/slug";

// ─── NodeDetail body ───────────────────────────────────────────────
function StatusDot({ status }) {
  const { t } = useTranslation();
  return <span className="sheet-peek-dot" title={t("status." + status)} style={{ background: toneColor(status) }} />;
}

// Live-ticking age label. Isolated so only this span re-renders each second,
// not the whole detail panel.
function HealthAge({ iso }) {
  const { i18n } = useTranslation();
  const fmt = useMemoD(() => new Intl.RelativeTimeFormat(i18n.language, { style: "narrow", numeric: "auto" }), [i18n.language]);
  const seconds = Math.floor((useNow() - Date.parse(iso)) / 1000);
  if (!Number.isFinite(seconds) || seconds < 0) return null;
  const [size, unit] = seconds >= 86400 ? [86400, "day"] : seconds >= 3600 ? [3600, "hour"]
    : seconds >= 60 ? [60, "minute"] : [1, "second"];
  return <time dateTime={iso} className="nd-health-age">{fmt.format(-Math.floor(seconds / size), unit)}</time>;
}

const STATUSES = ['unknown','ok','warn','err'];

// Small monoline padlock — replaces the 🔒 emoji on locked spec rows so
// the icon scales/colours with the surrounding text instead of looking
// like an unsized inline glyph.
const LockIcon = ({ size = 12 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="2.5" y="6.5" width="9" height="6" rx="1.2" />
    <path d="M4.5 6.5V4.5a2.5 2.5 0 0 1 5 0v2" />
  </svg>
);

// Editable spec-style row — mirrors the design's SpecRow but with a
// real inline edit mode. Click ✎ to start editing; Enter saves, Escape
// cancels, click outside also saves. `renderEditor` lets callers swap
// the plain text input for a select.
function EditableSpecRow({
  k,
  value,
  display,
  onSave,
  renderEditor,
  onDelete,
}) {
  const [editing, setEditing] = useStateD(false);
  const [draft, setDraft] = useStateD(value);
  const [busy, setBusy] = useStateD(false);
  const editRowRef = useRefD<HTMLDivElement | null>(null);

  useEffectD(() => { if (!editing) setDraft(value); }, [value, editing]);

  // Optional `override` lets a renderer that picks-and-commits (e.g. a
  // <select>) bypass the setDraft + setTimeout dance — which had a stale
  // closure: setTimeout captured the previous render's commit, which read
  // the previous render's `draft` (still equal to value), so `draft===value`
  // returned early and the PATCH never ran. Passing the new value directly
  // sidesteps the closure entirely.
  const commit = async (override?: any) => {
    const next = override !== undefined ? override : draft;
    if (next === value) { setEditing(false); return; }
    setBusy(true);
    try { await onSave(next); setEditing(false); }
    catch (e) { /* leave editing mode so user can fix */ }
    finally { setBusy(false); }
  };
  const cancel = () => { setDraft(value); setEditing(false); };

  // While the row is in edit mode, exit it when the user clicks outside or
  // presses Esc. Without this, custom editors that have their own popup
  // (e.g. our Dropdown for the parent picker) only handled Esc/outside
  // *while the popup itself was open* — once collapsed back to the trigger,
  // Esc bubbled up to NodeDetail (closing the whole sheet) and outside
  // clicks did nothing. Capture phase + stopPropagation keeps Esc from
  // reaching the sheet's window listener.
  useEffectD(() => {
    if (!editing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      (e as any).stopImmediatePropagation?.();
      cancel();
    };
    const onDoc = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (!editRowRef.current || !t) return;
      // Inside the editing row stays in edit mode.
      if (editRowRef.current.contains(t)) return;
      // The Dropdown menu is portal-rendered to body; clicks on its menu
      // shouldn't be treated as "outside" the editor.
      if (t.closest('.sd-dropdown-menu')) return;
      cancel();
    };
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('mousedown', onDoc);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.removeEventListener('mousedown', onDoc);
    };
  }, [editing, value]);

  if (editing) {
    const editor = renderEditor
      ? renderEditor(draft, setDraft, commit, cancel)
      : <input
          className="spec-v-input"
          value={draft ?? ''}
          autoFocus
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => commit()}
          onKeyDown={(e) => {
            if (e.key === 'Enter')  { e.preventDefault(); commit(); }
            if (e.key === 'Escape') { e.preventDefault(); cancel(); }
          }}
        />;
    return (
      <div ref={editRowRef} className="spec spec--curated spec--editing">
        <div className="spec-k">{k}</div>
        <div className="spec-v">{editor}</div>
        <div className="spec-tag" />
      </div>
    );
  }

  // Double-click on the value enters edit mode. No ✎ button — the row
  // is "obviously" editable because the input snaps in on dblclick,
  // and the value cell gets a subtle hover affordance via CSS. An optional
  // ✕ removes the field (used for manual fields).
  return (
    <div className="spec spec--curated spec--editable" onDoubleClick={() => setEditing(true)} title="double-click to edit">
      <div className="spec-k">{k}</div>
      <div className="spec-v">{display ?? (value || '—')}</div>
      <div className="spec-tag">
        {onDelete && <button className="spec-del" title="remove" aria-label="remove" onClick={(e) => { e.stopPropagation(); onDelete(); }}>✕</button>}
      </div>
    </div>
  );
}

// Read-only row for immutable fields like id. Same row layout as the
// auto-synced spec rows so it's visually grouped with "the system owns
// this".
function LockedSpecRow({ k, value }) {
  return (
    <div className="spec spec--auto">
      <div className="spec-k">{k}</div>
      <div className="spec-v">{String(value)}</div>
      <div className="spec-tag"><span className="spec-lock" title="immutable"><LockIcon /></span></div>
    </div>
  );
}

// Header icon picker — click to open a small grid of icon options.
// Suggestion order: the type's default icon first, then the rest.
// User can also "reset to default" to clear any custom override.
export function HeaderIcon({ node }) {
  const { updateNode } = useSorack();
  const [open, setOpen] = useStateD(false);
  const wrapRef = useRefD(null);
  const current = iconForNode(node);
  const typeDefault = iconForType(node.type || node.kind);
  const hasOverride = !!node.meta?.iconKind;

  useEffectD(() => {
    if (!open) return;
    const onDown = (e) => { if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const pick = async (kind) => {
    setOpen(false);
    // Partial meta PATCH: null clears iconKind (server strips it), else sets it.
    try { await updateNode(node.id, { meta: { iconKind: kind } }); } catch (e) { console.error(e); }
  };

  // Suggested ordering: type default first, then everything else.
  const ordered = [
    typeDefault,
    ...ALL_ICON_KINDS.filter((k) => k !== typeDefault),
  ];

  return (
    <div className="header-icon-wrap" ref={wrapRef}>
      <button className="sheet-head-icon header-icon-btn" onClick={() => setOpen((o) => !o)} title="change icon">
        <NodeIcon node={node} size={28} />
      </button>
      {open && (
        <div className="icon-picker-pop">
          <div className="icon-picker-grid">
            {ordered.map((k) => (
              <button
                key={k}
                className={`icon-picker-cell ${k === current ? 'icon-picker-cell--on' : ''}`}
                onClick={() => pick(k)}
                aria-pressed={k === current}
                title={k === typeDefault ? `${k} (default for ${node.type})` : k}
              >
                <NodeIcon kind={k} size={24} />
              </button>
            ))}
          </div>
          {hasOverride && (
            <button className="icon-picker-reset" onClick={() => pick(null)}>
              reset to {typeDefault} (type default)
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// Header name editor — name lives at the top of the sheet, so we don't
// duplicate it in spec rows. Double-click swaps the text for an input.
// `onIdChange` is fired when the rename triggered an id re-slug (only
// happens once, on the first rename of an auto-named placeholder).
export function EditableHeaderName({ node, onIdChange }: { node: any; onIdChange?: (id: string) => void }) {
  const { renameNode } = useSorack();
  const [editing, setEditing] = useStateD(false);
  const [draft, setDraft] = useStateD(node.name);
  // Keep the original edit precondition while the inventory polls. Enter and
  // blur can both commit the same draft before the first request returns.
  const editStart = useRefD({ id: node.id, name: node.name, renameNode });
  const saving = useRefD(false);
  useEffectD(() => { setEditing(false); }, [node.id, node.uid]);

  const commit = async () => {
    if (saving.current) return;
    const start = editStart.current;
    if (draft === start.name || !draft.trim() || start.id !== node.id) { setEditing(false); return; }
    saving.current = true;
    try {
      const newId = await start.renameNode(start.id, draft.trim());
      if (newId && newId !== start.id) onIdChange?.(newId);
      setEditing(false);
    } catch {
      // The shared notice reports the failure. Keep the draft for review.
    } finally { saving.current = false; }
  };
  const cancel = () => { setDraft(node.name); setEditing(false); };

  if (editing) {
    return (
      <input
        className="sheet-head-name-input"
        value={draft}
        autoFocus
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter')  { e.preventDefault(); commit(); }
          if (e.key === 'Escape') { e.preventDefault(); cancel(); }
        }}
      />
    );
  }
  return (
    <div className="sheet-head-name" onDoubleClick={() => {
      editStart.current = { id: node.id, name: node.name, renameNode };
      setDraft(node.name);
      setEditing(true);
    }} title="double-click to rename">
      {node.name}
    </div>
  );
}

export function EditableHeaderType({ node, onOpenGallery }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="sheet-head-kind sheet-head-kind--pick"
      onClick={() => onOpenGallery?.()}
      title={t('infraChange.title')}
      aria-haspopup="dialog"
    >
      {node.kind || node.type}
    </button>
  );
}

// New-node setup form (replaces NodeDetail body while node.meta.idAuto is
// true). Four fields: name, id, infra type, software list. The form keeps
// name/id in local state and commits them only on "Done" via renameNode +
// rekey — that's also when meta.idAuto drops and the panel switches over to
// the normal detail body. Type and software commit immediately through the
// galleries (so the graph icon + software badges update in real time and
// the choices persist if the user navigates away and back).
function NewNodeSetup({ node, updateNode, renameNode, allNodes, onIdChange }) {
  const { t } = useTranslation();
  // Strip the auto-placeholder names ("New", "New 2", …) so the user starts
  // with an empty field rather than having to delete the placeholder first.
  const isPlaceholderName = (s: string) => s === 'New' || /^New \d+$/.test(s);
  const [name, setName] = useStateD(isPlaceholderName(node.name || '') ? '' : (node.name || ''));
  const [idDraft, setIdDraft] = useStateD('');
  const [idManual, setIdManual] = useStateD(false);

  // Other-node ids (this node's own id is excluded — the rekey replaces it).
  const takenIds = useMemoD(() => {
    const s = new Set<string>();
    for (const n of allNodes) if (n?.id && n.id !== node.id) s.add(n.id);
    return s;
  }, [allNodes, node.id]);

  // While auto, mirror name → id slug. If the slug collides with another
  // node, uniqueSlug appends a counter (host → host-1 → host-2 → …) so the
  // user doesn't have to intervene. Deterministic, so no useRef stabilization
  // is needed — the same base always resolves to the same id.
  useEffectD(() => {
    if (idManual) return;
    const base = slugify(name) || '';
    if (!base) { setIdDraft(''); return; }
    setIdDraft(uniqueSlug(base, takenIds));
  }, [name, idManual, takenIds]);

  const [infraGalleryOpen, setInfraGalleryOpen] = useStateD(false);
  const [swGalleryOpen, setSwGalleryOpen] = useStateD(false);

  const swItems = softwareForInfra(node.type);
  const selectedSwIds = softwareIds(node);

  // Validation. Done is enabled only when name is non-empty, an infra type
  // is picked (always true since seed → curated default), and the id is a
  // valid slug that doesn't collide with another node. While auto, collisions
  // are resolved by the suffix logic above; the only way to land on a
  // collision is to hand-edit the id, so the error message only surfaces
  // for the manual case.
  const nameOk = name.trim().length > 0;
  const typeOk = !!node.type;
  const idClean = idDraft.trim();
  const idShapeOk = idClean.length > 0 && /^[a-z0-9][a-z0-9-]*$/.test(idClean);
  const idCollision = takenIds.has(idClean);
  const canFinish = nameOk && typeOk && idShapeOk && !idCollision;
  const [saveFailed, setSaveFailed] = useStateD(false);

  const onFinish = async () => {
    if (!canFinish) return;
    setSaveFailed(false);
    try {
      const newId = await renameNode(node.id, name.trim(), { nextId: idClean });
      // Rekey changed the id; tell the parent so its selectedId follows.
      // Otherwise the detail panel would point at the now-deleted old id and
      // briefly blank out (NODES[oldId] = undefined → NodeDetail returns null).
      if (onIdChange && newId !== node.id) onIdChange(newId);
    } catch { setSaveFailed(true); }
  };

  return (
    <>
      <div className="nd-setup-form">
        <div className="nd-setup-h">{t('nd.newNodeSetup', { defaultValue: 'new node — pick a type to scaffold its fields' })}</div>

        <label className="nd-setup-row">
          <span className="nd-setup-lbl">{t('nd.setupName', { defaultValue: 'name' })}</span>
          <input
            className="nd-setup-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('nd.setupNamePh', { defaultValue: 'new node name' })}
            autoFocus
          />
        </label>

        <label className="nd-setup-row">
          <span className="nd-setup-lbl">{t('nd.setupId', { defaultValue: 'id' })}</span>
          <span className="nd-setup-id-wrap">
            <input
              className={`nd-setup-input ${idCollision || (idClean && !idShapeOk) ? 'nd-setup-input--err' : ''}`}
              value={idDraft}
              onChange={(e) => { setIdDraft(e.target.value); setIdManual(true); }}
            />
            {!idManual && <span className="nd-setup-tag">{t('nd.autoField', { defaultValue: '(auto)' })}</span>}
          </span>
        </label>
        {saveFailed && <div role="alert" className="nd-setup-err">{t("archive.idError")}</div>}
        {idCollision && <div className="nd-setup-err">{t('nd.setupIdTaken', { defaultValue: 'id already in use' })}</div>}
        {!idCollision && idClean && !idShapeOk && (
          <div className="nd-setup-err">{t('nd.setupIdInvalid', { defaultValue: 'use a-z, 0-9, and -' })}</div>
        )}

        <div className="nd-setup-row">
          <span className="nd-setup-lbl">{t('nd.setupType', { defaultValue: 'type' })}</span>
          <button type="button" className="nd-setup-btn" onClick={() => setInfraGalleryOpen(true)}>
            {node.type}
          </button>
        </div>

        <div className="nd-setup-row">
          <span className="nd-setup-lbl">{t('nd.setupSoftware', { defaultValue: 'software' })}</span>
          <div className="nd-setup-sw">
            <button
              type="button"
              className="nd-setup-btn"
              onClick={() => setSwGalleryOpen(true)}
              disabled={swItems.length === 0}
            >
              {t('nodeActions.configureSoftware', { defaultValue: 'Configure software…' })}
            </button>
            {selectedSwIds.length > 0 && (
              <div className="nd-setup-chips">
                {selectedSwIds.map((swId) => (
                  <span key={swId} className="nd-setup-chip">{program(node, swId)?.name || swId}</span>
                ))}
              </div>
            )}
          </div>
        </div>

        <button
          type="button"
          className="nd-setup-finish"
          disabled={!canFinish}
          onClick={onFinish}
        >
          {t('nd.setupFinish', { defaultValue: 'Done' })}
        </button>
      </div>

      {infraGalleryOpen && (
        <InfraTypeDialog node={node} onClose={() => setInfraGalleryOpen(false)} />
      )}
      {swGalleryOpen && <SoftwareDialog node={node} onClose={() => setSwGalleryOpen(false)} />}
    </>
  );
}

// (software is shown/managed in the detail body via SoftwareSections, not the
// header — the header stays infra-only.)

// ─── Per-type detail body (schema-driven) ──────────────────────────
// Walks TYPE_DETAIL[type]: field defs become labeled rows (read from the
// matching meta bag, hidden when the source hasn't filled them), widget defs
// become reusable widgets that self-hide until their observed data lands.

function fmtVal(v) {
  if (Array.isArray(v)) return v.join(', ');
  if (v && typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

// One labeled resource bar. `m` is meta.observed.metrics[key], shaped as
// { used, total, unit? } or { pct }. Renders "—" gracefully if partial.
function MetricGauge({ label, m }) {
  const pct = typeof m?.pct === 'number'
    ? Math.round(m.pct)
    : (m && typeof m.used === 'number' && m.total ? Math.round((m.used / m.total) * 100) : null);
  const tone = pct == null ? '' : pct >= 90 ? 'nd-gauge--err' : pct >= 75 ? 'nd-gauge--warn' : '';
  return (
    <div className={`nd-gauge ${tone}`}>
      <div className="nd-gauge-top">
        <span className="nd-gauge-label">{label}</span>
        <span className="nd-gauge-val">{pct != null ? `${pct}%` : '—'}</span>
      </div>
      <div className="nd-gauge-track"><div className="nd-gauge-fill" style={{ width: `${pct ?? 0}%` }} /></div>
      {(m && typeof m.used === 'number' && typeof m.total === 'number') && (
        <div className="nd-gauge-sub">{m.used} / {m.total}{m.unit ? ` ${m.unit}` : ''}</div>
      )}
    </div>
  );
}

// Gauges stay on the infra-axis bag (meta.observed.metrics). Earlier this
// fell through to any software's metrics bag, which let a proxmox software
// secretly populate host metrics — breaking the rule that host axis
// shouldn't depend on what software is attached. When a host-axis adapter
// lands (system source), it'll write meta.observed.metrics; until then the
// gauges self-hide.
function GaugesWidget({ node, def, t }) {
  const metrics = node?.meta?.observed?.metrics ?? {};
  const items = (def.metrics || []).map((k) => ({ k, m: metrics[k] })).filter((x) => x.m);
  if (!items.length) return null;
  return (
    <section className="nd-section">
      <div className="nd-section-h"><span>{t(def.header)}</span></div>
      <div className="nd-gauges">
        {items.map(({ k, m }) => <MetricGauge key={k} label={k} m={m} />)}
      </div>
    </section>
  );
}

// k8s workload tallies — observed.k8s.{pods,deployments,…} as { ready, total }
// or { count }. Renders ready/total when both present, else the bare count.
function CountGridWidget({ node, def, t }) {
  const k = node?.meta?.observed?.k8s;
  if (!k) return null;
  const cells = [
    ['pods', k.pods], ['deploys', k.deployments], ['statefulsets', k.statefulsets],
    ['services', k.services], ['ingresses', k.ingresses],
  ].filter(([, v]) => v);
  if (!cells.length) return null;
  return (
    <section className="nd-section">
      <div className="nd-section-h"><span>{t(def.header)}</span></div>
      <div className="nd-countgrid">
        {cells.map(([label, v]) => {
          const total = v.total ?? v.count;
          const show = (v.ready != null && v.total != null) ? `${v.ready}/${total}` : String(total ?? '—');
          const short = v.total != null && v.ready != null && v.ready < v.total;
          return (
            <div key={label} className={`nd-count ${short ? 'nd-count--short' : ''}`}>
              <div className="nd-count-v">{show}</div>
              <div className="nd-count-k">{label}</div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

// Per-pod / per-workload list — observed.k8s.workloads = [{ name, kind, status }].
// Own grid (name gets the flex column) so long pod names don't get crushed
// into the icon slot the .nd-child grid reserves.
function WorkloadListWidget({ node, def, t }) {
  const list = node?.meta?.observed?.k8s?.workloads;
  if (!list || !list.length) return null;
  return (
    <section className="nd-section">
      <div className="nd-section-h"><span>{t(def.header)} <span className="nd-section-c">{list.length}</span></span></div>
      <div className="nd-workloads">
        {list.map((w, i) => (
          <div key={i} className="nd-workload">
            <span className="nd-workload-name" title={w.name}>{w.name}</span>
            <span className="nd-workload-kind">{w.kind}</span>
            <StatusDot status={w.status} />
          </div>
        ))}
      </div>
    </section>
  );
}

// Shared field-row renderer for a given list of FieldDefs. Manual fields are
// editable (✕ to clear); adapter fields are read-only and show a greyed
// "(auto)" when empty. `showAll` false hides empty rows. Used by the infra
// spec AND each software section.
const isFieldSet = (v) => v !== undefined && v !== null && v !== '';
function FieldRows({ node, fieldDefs, setManual, showAll, swId }: { node: any; fieldDefs: any[]; setManual: any; showAll: boolean; swId?: string }) {
  const { t } = useTranslation();
  return (
    <>
      {fieldDefs.map((def) => {
        const val = fieldValue(node, def, swId);
        const has = isFieldSet(val);
        if (!has && !showAll) return null;
        // Manual override = the user typed a value into meta.manual.<key>.
        // For manual-source fields this is the only source; for auto-source
        // fields it wins over the adapter reading. Delete is offered only
        // when there's something the user owns to remove (an override or a
        // manual-source value) — you can't "delete" an adapter reading.
        const overridden = isFieldSet(node?.meta?.manual?.[def.key]);
        const canDelete = def.source === 'manual' ? has : overridden;
        const display = has
          ? `${fmtVal(val)}${def.unit ? ` ${def.unit}` : ''}`
          : t('nd.autoField', { defaultValue: '(auto)' });
        return (
          <EditableSpecRow
            key={def.key}
            k={def.label}
            value={has ? String(val) : ''}
            display={display}
            onSave={(v) => setManual(def.key, v)}
            onDelete={canDelete ? () => setManual(def.key, null) : undefined}
          />
        );
      })}
    </>
  );
}

// "+ field" affordance: add a manual field. Offers the type's schema-declared
// but currently-unset manual keys, plus a custom key. Per-type field richness
// (special editors, validation) comes later; this is the generic mechanism.
function AddFieldRow({ node, onAdd }) {
  const { t } = useTranslation();
  const [open, setOpen] = useStateD(false);
  const [key, setKey] = useStateD('');
  const [val, setVal] = useStateD('');
  const [msg, setMsg] = useStateD('');

  // Declared type fields are shown inline (show-all), so "+ field" is for a
  // CUSTOM key the schema doesn't cover.
  const reset = () => { setOpen(false); setKey(''); setVal(''); setMsg(''); };
  const save = () => {
    const k = key.trim();
    if (!k) { setMsg(t('nd.needKey', { defaultValue: 'key required' })); return; }
    if (!val.trim()) { setMsg(t('nd.needValue', { defaultValue: 'value required' })); return; }
    onAdd(k, val);
    reset();
  };

  if (!open) {
    return <button className="nd-addfield-sm" onClick={() => setOpen(true)}>+ {t('nd.addCustomField', { defaultValue: 'custom field' })}</button>;
  }
  return (
    <div className="nd-addfield-form">
      <input className="spec-v-input" placeholder="key" value={key} autoFocus onChange={(e) => setKey(e.target.value)} />
      <input
        className="spec-v-input"
        placeholder="value"
        value={val}
        onChange={(e) => setVal(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') save(); if (e.key === 'Escape') reset(); }}
      />
      <button className="nd-addfield-btn nd-addfield-btn--save" onClick={save}>{t('action.save')}</button>
      <button className="nd-addfield-btn" onClick={reset}>{t('action.cancel')}</button>
      {msg && <div className="nd-addfield-msg">{msg}</div>}
    </div>
  );
}

const setManualFor = (node, updateNode) => (key, v) =>
  updateNode(node.id, { meta: { manual: { [key]: (v === '' || v == null ? null : v) } } }).catch((err) => console.error(err));

// Infra (axis 1) spec rows: the infra type's fields + any leftover/custom
// manual keys + "+ custom field". Software fields live in their own sections
// (SoftwareSections), not here.
function TypeSpecRows({ node, updateNode, showAll }) {
  const setManual = setManualFor(node, updateNode);
  const infraDefs = infraEntries(node).filter((e) => !isWidget(e));
  // Declared manual keys across infra AND every selected software, so a
  // software field never shows up here as an "extra".
  const declared = new Set(infraDefs.filter((d) => d.source === 'manual').map((d) => d.key));
  for (const id of softwareIds(node)) {
    for (const e of (SOFTWARE[id]?.entries || [])) {
      if (!isWidget(e) && (e.source === 'manual' || e.selectable)) declared.add(e.key);
    }
  }
  const manual = node?.meta?.manual || {};
  const extras = Object.keys(manual).filter((k) => !declared.has(k) && isFieldSet(manual[k]));
  return (
    <>
      <FieldRows node={node} fieldDefs={infraDefs} setManual={setManual} showAll={showAll} />
      {extras.map((k) => (
        <EditableSpecRow key={'x-' + k} k={humanizeKey(k)} value={String(manual[k])} onSave={(v) => setManual(k, v)} onDelete={() => setManual(k, null)} />
      ))}
      <AddFieldRow node={node} onAdd={setManual} />
    </>
  );
}

// Both actions open the software dialog. Removing requires confirmation.
function SoftwareKebab({ onConfigure, onRemove }: { onConfigure: () => void; onRemove: () => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useStateD(false);
  return (
    <div className="nd-sw-kebab-wrap">
      <button
        type="button"
        className="nd-sw-kebab"
        onClick={() => setOpen((o) => !o)}
        title={t('action.more', { defaultValue: 'more actions' })}
        aria-label={t('action.more', { defaultValue: 'more actions' })}
      >
        {/* Same SVG as App.tsx Ic.kebab — Unicode ⋮ has asymmetric metrics
            across fonts, so we render the dots ourselves to stay centered. */}
        <svg width="18" height="18" viewBox="0 0 22 22" fill="currentColor">
          <circle cx="11" cy="5" r="1.7" />
          <circle cx="11" cy="11" r="1.7" />
          <circle cx="11" cy="17" r="1.7" />
        </svg>
      </button>
      {open && (
        <>
          {/* Click anywhere outside to dismiss. Fixed so the menu doesn't
              trap pointer events outside the section. */}
          <div className="nd-sw-kebab-backdrop" onClick={() => setOpen(false)} />
          {/* Items reuse .action-menu-item so they match the right-click /
              sheet-kebab popover exactly (icon col + label + danger soft
              hover). Outer .nd-sw-kebab-menu only handles positioning. */}
          <div className="nd-sw-kebab-menu" role="menu">
            <button type="button" className="action-menu-item" onClick={() => { setOpen(false); onConfigure(); }}>
              <span className="action-menu-icon"><GearIcon size={14} /></span>
              <span className="action-menu-label">{t('nodeActions.configureThis', { defaultValue: 'Configure…' })}</span>
            </button>
            <button type="button" className="action-menu-item action-menu-item--danger" onClick={() => { setOpen(false); onRemove(); }}>
              <span className="action-menu-icon">
                <svg width="14" height="14" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M4 5h10M7 5V3.5h4V5M5.5 5l.6 9a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-9" />
                </svg>
              </span>
              <span className="action-menu-label">{t('nodeActions.remove', { defaultValue: 'Remove' })}</span>
            </button>
          </div>
        </>
      )}
    </div>
  );
}

// Never include query parameters, fragments or credentials in overview rows.
function checkDetail(probe, health, check, t) {
  if (!probe) return "";
  const parts = [check && check.reason !== "result" ? t("health." + check.reason) : health?.message];
  if (probe.type === "http") {
    try { parts.push(new URL(probe.url).pathname); } catch { /* Legacy incomplete target. */ }
  } else if (probe.type === "tcp" && probe.port) parts.push("TCP " + probe.port);
  return parts.filter(Boolean).join(" · ");
}

function BranchRow({ s, onJumpNode, parent = "" }) {
  const { t } = useTranslation();
  const state = subtreeState(s) ?? inventoryTone(s);
  const checks = s.currentHealth?.checks;
  const apps = softwareIds(s);
  const faults = apps.filter(id => checks?.[id]?.status === "err");
  const names = (faults.length ? faults : apps).map(id => program(s, id)?.name ?? id);
  const first = faults[0];
  const reason = faults.length === 1 ? s.meta.observed?.software?.[first]?.health?.message : "";
  const summary = (checks?.infra?.status === "err" || (!checks && state === "err"))
    ? [t("sw.baseCheck"), s.meta.observed?.health?.message, faults.length ? names.join(", ") : ""].filter(Boolean).join(" · ")
    : [names.join(", "), reason].filter(Boolean).join(" · ");
  return <button type="button" key={s.id} className="nd-child svc-row" onClick={() => onJumpNode(s.id)}>
    <span className="nd-child-icon"><NodeIcon node={s} /></span>
    <span className="nd-child-name" title={s.name}>{s.name}
      {(parent || summary) && <small title={summary}>{[parent, summary].filter(Boolean).join(" · ")}</small>}
    </span>
    <span className="sw-state" style={{ color: toneColor(state) }}>
      {faults.length && checks.infra?.status !== "err" ? t("sw.appFaults", { count: faults.length }) : t("status." + state)}
    </span>
  </button>;
}

function BranchList({ rows, nodes, branch, onChange, onPick }) {
  const { t } = useTranslation();
  const { filter = "all", query = "", platform } = branch ?? {};
  const q = query.trim().toLowerCase();
  const matched = rows.filter(n => !q || [n.name, n.id, nodes[n.parentId]?.name]
    .some(value => value?.toLowerCase().includes(q)));
  const count = key => matched.filter(n => subtreeState(n) === key).length;
  const err = count("err"), warn = count("warn");
  const options = { all: matched.length, err, warn, ...(filter === "issues" ? { issues: err + warn } : {}) };
  const list = matched.filter(n => {
    const state = subtreeState(n);
    return filter === "all" || state === filter || (filter === "issues" && ["err", "warn"].includes(state));
  });
  return <section className="svc-list branch-list">
    {platform && <strong>{t("branch.scope")}</strong>}
    <input type="search" value={query} placeholder={t("branch.search")} aria-label={t("branch.search")}
      onChange={e => onChange({ query: e.target.value })} />
    <div className="branch-options">
      {Object.entries(options).map(([key, total]) =>
        <button key={key} aria-pressed={filter === key} onClick={() => onChange({ filter: key })}>
          {t("branch." + key)} {total}
        </button>)}
    </div>
    {!list.length && <span className="sw-reason">{t("branch.empty")}</span>}
    {list.map(n => <BranchRow key={n.id} s={n} onJumpNode={onPick}
      parent={n.parentId !== branch?.root ? nodes[n.parentId]?.name : ""} />)}
    {(filter !== "all" || query) && <button className="nf-btn" onClick={() => onChange({ filter: "all", query: "" })}>
      {t("branch.show")}
    </button>}
  </section>;
}

function NamespaceServices({ services, onJumpNode }) {
  const { t } = useTranslation();
  const [onlyFaults, setOnlyFaults] = useStateD(false);
  const [expanded, setExpanded] = useStateD(false);
  const failed = services.filter(s => inventoryTone(s) === "err");
  const list = onlyFaults ? failed : [...failed, ...services.filter(s => inventoryTone(s) !== "err")];
  return <section className="nd-section svc-list">
    <div className="sw-summary-head">
      <strong>{t("sw.services", { count: services.length })}</strong>
      <button type="button" className="sw-link" aria-pressed={onlyFaults}
        onClick={() => { setOnlyFaults(!onlyFaults); setExpanded(false); }}>
        {onlyFaults ? t("sw.showAll") : t("sw.faultsOnly", { count: failed.length })}
      </button>
    </div>
    {!list.length && <span className="sw-reason">{t("sw.noFaults")}</span>}
    {(expanded ? list : list.slice(0, 6)).map(s => {
      return <BranchRow key={s.id} s={s} onJumpNode={onJumpNode} />;
    })}
    {list.length > 6 && <button type="button" className="sw-link" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{expanded ? t("sw.fold") : t("sw.moreServices", { count: list.length - 6 })}</button>}
  </section>;
}

function SoftwareSections({ node, updateNode, showAll, onConfigureSoftware }) {
  const checks = node.currentHealth?.checks;
  const ids = softwareIds(node);
  const state = (id: string) => checks?.[id]?.status ?? (node.meta?.softwareProbes?.[id] ? "unknown" : "unmonitored");
  const priority = ["err", "warn", "unknown", "ok", "maintenance", "unmonitored"];
  ids.sort((a,b) => priority.indexOf(state(a)) - priority.indexOf(state(b)));
  const watched = ids.filter(id => state(id) !== "unmonitored").length;
  const setManual = setManualFor(node, updateNode);
  const { t, i18n } = useTranslation();
  return (
    <>
      {(!!ids.length || softwareForInfra(node.type).length > 0) && <div className="sw-summary-head">
        <div className="sw-count">
          <strong>{t("health.summary", { count: ids.length })}</strong>
          {!!ids.length && <span>{t("health.coverage", { watched, off: ids.length - watched })}</span>}
        </div>
        {softwareForInfra(node.type).length > 0 && <button type="button" className="sw-open nf-btn"
          aria-label={t("sw.title")} onClick={() => onConfigureSoftware?.()}>
          <GearIcon size={16} />{t("settings.title")}
        </button>}
      </div>}
      {ids.map((id) => {
        const tpl = program(node, id);
        const custom = customOf(node.meta, id);
        if (!tpl) return null;
        const defs = tpl.entries.filter((e) => !isWidget(e) && !e.selectable);
        const selectable = tpl.entries.filter(e => !isWidget(e) && e.selectable);
        const pg = id === 'postgresql' && node.meta?.observed?.software?.postgresql;
        const reading = node.meta?.observed?.software?.[id]?.health;
        const detail = serviceType(node.type) || custom
          ? checkDetail(node.meta?.softwareProbes?.[id], reading, checks?.[id], t)
          : ["err", "warn"].includes(state(id)) && reading?.message;
        const visible = selectable.map(def => ({ def, ...softwareField(node, id, def.key) }))
          .filter(row => row.mode !== 'unset' && isFieldSet(row.value));
        return (
          <section key={id} className="nd-section sw-summary-item" data-state={state(id)}>
            <div className="nd-section-h">
              <button type="button" className="sw-name" onClick={() => onConfigureSoftware?.(id)}>
                <CardIcon mode="software" softwareNode={node} id={id} size={18} />{tpl.name}
              </button>
              <span className="sw-state">{t("status." + state(id))}</span>
              <SoftwareKebab
                onConfigure={() => onConfigureSoftware?.(id)}
                onRemove={() => onConfigureSoftware?.(id, 'remove')}
              />
            </div>
            {detail && <span className="sw-reason">{detail}</span>}
            <div className="specs">
              {custom?.version && <div className="spec"><span className="spec-k">{t("sw.version")}</span>
                <span className="spec-v">{custom.version}</span></div>}
              <FieldRows node={node} fieldDefs={defs} setManual={setManual} showAll={showAll} swId={id} />
              {visible.map(({ def, value, mode, observed }) => {
                const label = loc(def.hint, i18n.language) || def.label;
                if (mode === 'auto') return <LockedSpecRow key={def.key} k={label} value={value} />;
                return <EditableSpecRow key={def.key} k={label} value={String(value)}
                  display={<>{String(value)}{observed != null && String(value) !== String(observed) &&
                    <small className="sw-reading">{t('sw.mode.collected', { value: observed })}</small>}</>}
                  onSave={v => setManual(def.key, v)} onDelete={() => setManual(def.key, null)} />;
              })}
              {pg?.pgCheckedAt && visible.length > 0 &&
                <LockedSpecRow k={t('pg.checked')} value={new Date(pg.pgCheckedAt).toLocaleString(i18n.language)} />}
            </div>
          </section>
        );
      })}
    </>
  );
}

// Type-specific widgets. `only` restricts to a subset so summary widgets
// (gauges / countGrid) can sit above the spec while the detailed workload
// list sits below it. Self-hide until their observed source has data.
function TypeWidgets({ node, only }) {
  const { t } = useTranslation();
  const widgets = infraEntries(node).filter(isWidget).filter((w) => !only || only.includes(w.widget));
  return (
    <>
      {widgets.map((w, i) => {
        if (w.widget === 'gauges') return <GaugesWidget key={i} node={node} def={w} t={t} />;
        if (w.widget === 'countGrid') return <CountGridWidget key={i} node={node} def={w} t={t} />;
        if (w.widget === 'workloadList') return <WorkloadListWidget key={i} node={node} def={w} t={t} />;
        return null; // childList: covered by the common "contains" section for now
      })}
    </>
  );
}

// Show the server's current assessment separately from the last sample.
function StatusLine({ node, updateNode, onOpenSettings }: { node: any; updateNode: any; onOpenSettings?: (aspect: string) => void }) {
  const { t } = useTranslation();

  const current = node.currentHealth;
  const previous = current?.primary === 'infra' ? node.meta?.observed?.health
    : node.meta?.observed?.software?.[current?.primary]?.health;
  const lastReading = previous && <p className="nd-last-reading">
    {t("health.last", { state: t("status." + previous.status) })}
    {Number.isFinite(Date.parse(previous.lastCheckedAt)) && <> · <HealthAge iso={previous.lastCheckedAt} /></>}
  </p>;
  const maintenance = node.meta?.maintenance as { since?: string } | undefined;
  const toggleMaintenance = () => {
    const patch = maintenance
      ? { meta: { maintenance: null } }
      : { meta: { maintenance: { since: new Date().toISOString() } } };
    updateNode(node.id, patch).catch((e: any) => console.error('toggle maintenance:', e));
  };

  if (maintenance) {
    return (
      <><div className="nd-health nd-health--maint">
        <span className="nd-health-dot nd-health-dot--maint" aria-hidden="true">
          <svg width="10" height="10" viewBox="0 0 22 22" fill="currentColor">
            <rect x="7" y="5" width="3" height="12" rx="0.5" />
            <rect x="12" y="5" width="3" height="12" rx="0.5" />
          </svg>
        </span>
        <span className="nd-health-status">{t('status.maintenance')}</span>
        <span className="nd-health-end">
          {maintenance.since && <HealthAge iso={maintenance.since} />}
          <button
            className="nd-health-add"
            onClick={(e) => { e.stopPropagation(); toggleMaintenance(); }}
            title={t('nd.resumeMonitoring', { defaultValue: 'resume monitoring' })}
            aria-label={t('nd.resumeMonitoring', { defaultValue: 'resume monitoring' })}
            type="button"
          >
            <svg width="10" height="10" viewBox="0 0 22 22" fill="currentColor" aria-hidden="true">
              <path d="M7 5l11 6-11 6V5z" />
            </svg>
          </button>
        </span>
      </div>{lastReading}</>
    );
  }

  const swProbes = node.meta?.softwareProbes ?? {};
  const keys = current ? Object.keys(current.checks) :
    [...(node.meta?.probe ? ['infra'] : []), ...softwareIds(node).filter(id => swProbes[id])];
  const aspects = keys.map(key => ({
    key,
    label: key === 'infra' ? t(serviceType(node.type) ? 'sw.baseCheck' : 'nd.aspectInfra') : program(node, key)?.name || key,
    health: key === 'infra' ? node.meta?.observed?.health : node.meta?.observed?.software?.[key]?.health,
    pendingType: key === 'infra' ? node.meta?.probe?.type : swProbes[key]?.type,
    check: current?.checks[key],
  }));
  const primaryKey = current?.primary ?? (keys.includes(node.meta?.statusPrimary) ? node.meta.statusPrimary : keys[0]);
  const primary = aspects.find(a => a.key === primaryKey);
  const service = serviceType(node.type);
  const base = service && primaryKey === "infra";

  const SettingsBtn = onOpenSettings ? (
    <button
      className="nd-health-settings"
      onClick={(e) => { e.stopPropagation(); onOpenSettings(primaryKey || 'infra'); }}
      title={t('nd.openMonitoringSettings', { defaultValue: 'monitoring settings' })}
      aria-label={t('nd.openMonitoringSettings', { defaultValue: 'monitoring settings' })}
      type="button"
    >
      <GearIcon size={14} />
    </button>
  ) : null;

  // Pause/maintenance entry — sits next to the gear so the operator can flip
  // a node into maintenance from the same surface they configure monitoring.
  const MaintenanceBtn = (
    <button
      className="nd-health-settings"
      onClick={(e) => { e.stopPropagation(); toggleMaintenance(); }}
      title={t('nd.enterMaintenance', { defaultValue: 'enter maintenance' })}
      aria-label={t('nd.enterMaintenance', { defaultValue: 'enter maintenance' })}
      type="button"
    >
      <svg width="12" height="12" viewBox="0 0 22 22" fill="currentColor" aria-hidden="true">
        <rect x="7" y="5" width="3" height="12" rx="0.5" />
        <rect x="12" y="5" width="3" height="12" rx="0.5" />
      </svg>
    </button>
  );

  // Pill row under the main line — only when there's more than one aspect.
  // Each pill's color tracks that aspect's observed status (pending = muted).
  const PillRow = aspects.length > 1 ? (
    <div className="nd-health-pills">
      {aspects.map((a) => {
        const status = a.check?.status ?? a.health?.status ?? 'pending';
        const active = a.key === primaryKey;
        return (
          <button
            key={a.key}
            type="button"
            className={`nd-health-pill nd-health-pill--${status} ${active ? 'nd-health-pill--active' : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              if (active) return;
              updateNode(node.id, { meta: { statusPrimary: a.key } }).catch((err: any) => console.error(err));
            }}
            title={a.label + " · " + (a.check && a.check.reason !== "result" ? t("health." + a.check.reason) : t("status." + status))}
            aria-pressed={active}
          >
            <span className="nd-health-pill-dot" />
            <span className="nd-health-pill-lbl">{a.label}</span>
          </button>
        );
      })}
    </div>
  ) : null;

  // Branch 1/2: at least one probe configured.
  if (primary && current && current.reason !== "result") {
    return <>
      <div className="nd-health nd-health--unknown" data-reason={current.reason}>
        <span className="nd-health-dot" />
        <span className="nd-health-status">{t("topology.unknown")} · {t("health." + current.reason)}</span>
        <span className="nd-health-end">{SettingsBtn}{MaintenanceBtn}</span>
      </div>
      {lastReading}
      {PillRow}
    </>;
  }
  if (primary?.health) {
    const h = primary.health;
    const message = base ? checkDetail(node.meta.probe, h, primary.check, t) : h.message;
    return (
      <>
        <div className={`nd-health nd-health--${h.status}${base ? " sw-base" : ""}`}>
          <span className="nd-health-dot" />
          <span className="nd-health-status">{service && primary.label + " · "}{t("status." + h.status)}{message && " · " + message}</span>
          {!service && <span className="nd-health-src">{t('nd.healthVia', { source: h.source, defaultValue: `via {{source}}` })}</span>}
          {typeof h.latencyMs === 'number' && <span className="nd-health-lat">{h.latencyMs}ms</span>}
          <span className="nd-health-end">
            {h.lastCheckedAt && <HealthAge iso={h.lastCheckedAt} />}
            {SettingsBtn}
            {MaintenanceBtn}
          </span>
        </div>
        {PillRow}
      </>
    );
  }
  if (primary?.pendingType) {
    return (
      <>
        <div className="nd-health nd-health--pending">
          <span className="nd-health-dot" />
          <span className="nd-health-status">{t('nd.awaitingCheck', { defaultValue: 'awaiting first check…' })}</span>
          <span className="nd-health-src">{t('nd.healthVia', { source: primary.pendingType, defaultValue: `via {{source}}` })}</span>
          <span className="nd-health-end">
            {SettingsBtn}
            {MaintenanceBtn}
          </span>
        </div>
        {PillRow}
      </>
    );
  }

  // Branch 3: not monitored. Row is the click target; explicit `+` for
  // affordance and accessibility. `onOpenSettings('infra')` lands in the
  // infra gallery — software monitoring needs the software card anyway.
  return (
    <div
      className="nd-health nd-health--off"
      onClick={() => onOpenSettings?.('infra')}
      role={onOpenSettings ? 'button' : undefined}
      tabIndex={onOpenSettings ? 0 : undefined}
      onKeyDown={(e) => { if (onOpenSettings && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onOpenSettings('infra'); } }}
    >
      <span className="nd-health-dot" />
      <span className="nd-health-status">{t('nd.notMonitored', { defaultValue: 'not monitored' })}</span>
      {/* Why, when someone bothered to say. "Not monitored" covers two very
          different situations — nobody has got to it yet, and it was left off
          on purpose because a probe here would lie (an identity proxy in
          front of the thing answers 200 whether or not the thing is alive).
          A sync that knows which can write the reason here. */}
      {typeof node.meta?.probeSkipped === 'string' && node.meta.probeSkipped && (
        <>
          <span className="nd-health-src" title={node.meta.probeSkipped}>{node.meta.probeSkipped}</span>
          <SyncedBy node={node} />
        </>
      )}
      <span className="nd-health-end">
        {onOpenSettings && (
          <button
            className="nd-health-add"
            onClick={(e) => { e.stopPropagation(); onOpenSettings('infra'); }}
            title={t('nd.setupMonitoring', { defaultValue: 'set up monitoring' })}
            aria-label={t('nd.setupMonitoring', { defaultValue: 'set up monitoring' })}
            type="button"
          >
            <svg width="12" height="12" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M11 5v12M5 11h12" />
            </svg>
          </button>
        )}
        {MaintenanceBtn}
      </span>
    </div>
  );
}

// ─── Probe (monitoring) control ────────────────────────────────────
// Opt-in: a node is monitored only once the operator configures meta.probe
// here. The form's probe type defaults from the node type and prefills what
// it can infer (k8s namespace = node name, tcp host = manual ip); the rest is
// entered. A "test" button runs the probe once (no save) so it can be
// verified before committing. Removing clears probe + its observed data.
//
// B-2: ProbeControl lives INSIDE the card-gallery's detail view (under the
// current type's card) — the "settings" surface. NodeDetail uses
// MonitoringSummary instead: a read-only status line + CTA that opens the
// gallery straight into that detail view.
// PROBE_TYPES is imported from the schema (single source of truth). Per-card
// restrictions come from allowedProbeTypesFor(node, aspect). Default probe
// type comes from the node's infra (INFRA_META.probe), via the schema helper
// infraProbeType(node).

function buildProbe(type, f) {
  if (type === 'tcp') return { type: 'tcp', host: f.host.trim(), port: Number(f.port) };
  if (type === 'http') return { type: 'http', url: f.url.trim(), ...(f.expect.trim() ? { expect: f.expect.trim() } : {}) };
  if (type === 'k8s') return { type: 'k8s', namespace: f.namespace.trim() };
  // proxmox: PVE node name required; host optional (the adapter falls back to
  // the node's own manual.ip, so a blank host uses that).
  if (type === 'proxmox') return { type: 'proxmox', node: f.node.trim(), ...(f.host.trim() ? { host: f.host.trim() } : {}) };
  // system: node_exporter scrape — host optional (adapter falls back to
  // manual.ip), port default 9100. Future transports go under `transport`.
  if (type === 'system') return { type: 'system', ...(f.host.trim() ? { host: f.host.trim() } : {}), ...(f.port.trim() ? { port: Number(f.port) } : {}) };
  return { type };
}
function probeSummary(p) {
  if (!p) return '';
  if (p.type === 'tcp') return `${p.host}:${p.port}`;
  if (p.type === 'http') return p.url;
  if (p.type === 'k8s') return p.namespace;
  if (p.type === 'proxmox') return p.node;
  if (p.type === 'system') return `${p.host || 'auto'}:${p.port || 9100}`;
  return p.type;
}

// Label-left / input-right row used by the monitoring form. MUST live outside
// ProbeControl: defining a component inside a component re-creates the type
// every render, so React unmounts/remounts the input each keystroke and the
// focus is lost. (That bug is what dropped the user from typing mid-IP.)
function ProbeField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="probe-field">
      <span className="probe-field-lbl">{label}</span>
      {children}
    </div>
  );
}

// Card-type-locked monitoring form. The card's probe type is fixed by the
// schema — INFRA_META.probe for infra cards, SOFTWARE[swId].probe for
// software cards. No dropdown. The form is always open — edits commit through
// Save; no editing toggle. Remove appears only when a probe already exists.
//
// `aspect` selects which slot this form reads/writes:
//   - 'infra'  → meta.probe (and meta.observed.health when monitored)
//   - swId     → meta.softwareProbes[swId] (and meta.observed.software[swId])
//
// host→HTTP / vm→proxmox / etc. mix-and-match is intentionally NOT supported
// (one card, one probe type). Multiple probes per node = one per aspect.
function ProbeControl({ node, updateNode, aspect = 'infra' }: { node: any; updateNode: any; aspect?: string }) {
  const { t } = useTranslation();
  const isInfra = aspect === 'infra';
  const probe = isInfra ? node.meta?.probe : node.meta?.softwareProbes?.[aspect];

  // Probe type is normally the card's schema default (INFRA_META.probe for an
  // infra card, SOFTWARE[swId].probe for a software card). But the operator
  // may want a different transport — e.g. a tcp/22 alive check on a host whose
  // schema default is 'system'. So the schema picks the default, an existing
  // saved probe pins it (so opening the form shows the saved type), and the
  // dropdown below the form lets the operator switch any time. buildProbe
  // already supports all PROBE_TYPES — no data-model change needed.
  const defaultType = isInfra ? infraProbeType(node) : softwareProbeType(aspect);
  const probeType: string = (probe?.type as string) ?? defaultType;
  const [type, setType] = useStateD<string>(probeType);
  // Re-sync local state when the saved probe's type changes (e.g. user saves
  // a new probe of a different type, or navigates between cards). Stays
  // stable across the React Query 5s refetch since probeType is a primitive.
  useEffectD(() => { setType(probeType); }, [probeType]);

  // CRITICAL: deps must be PRIMITIVE, not the `probe` object. React Query
  // refetches inventory every 5s, returning a new node object reference each
  // time — but the actual probe values are unchanged. If we depend on `probe`
  // (object identity), useMemoD recomputes `initial`, the reset effect fires,
  // and the user's half-typed input (e.g. an unsaved TCP port) gets blown
  // away every 5 seconds. Decomposing into the underlying primitive fields
  // keeps `initial` stable across refetches.
  const initial = useMemoD(() => ({
    host: probe?.host ?? (type === 'tcp' ? (node.meta?.manual?.ip ?? '') : ''),
    port: probe?.port != null ? String(probe.port) : (type === 'system' ? '9100' : ''),
    freshness: probe?.freshnessMultiplier ?? 0,
    url: probe?.url ?? '',
    expect: probe?.expect ?? '',
    namespace: probe?.namespace ?? (type === 'k8s' ? node.name : ''),
    pveNode: probe?.node ?? (type === 'proxmox' ? (node.meta?.manual?.hostname ?? '') : ''),
  }), [
    probe?.freshnessMultiplier, probe?.host, probe?.port, probe?.url, probe?.expect, probe?.namespace, probe?.node,
    type, node.id, node.name, node.meta?.manual?.ip, node.meta?.manual?.hostname,
  ]);

  const [f, setF] = useStateD(initial);
  const [test, setTest] = useStateD<any>(null); // null | 'running' | {status,latencyMs,message}
  const [busy, setBusy] = useStateD(false);
  const [msg, setMsg] = useStateD('');
  // Brief "Saved ✓" feedback on a successful save (clears after 1.8s) so the
  // user has something to confirm the write landed. Timer is cleared on
  // unmount to avoid a setState on a stale component.
  const [justSaved, setJustSaved] = useStateD(false);
  const savedTimerRef = useRefD<any>(null);
  useEffectD(() => () => { if (savedTimerRef.current) clearTimeout(savedTimerRef.current); }, []);
  // Reset the form when the underlying node/probe/type changes (e.g. user
  // navigates between cards or the collector flips a value). Otherwise stale
  // local state survives across nodes.
  useEffectD(() => { setF(initial); setTest(null); setMsg(''); }, [initial]);

  const validationMsg = () => {
    if (type === 'tcp') return t('nd.needHostPort', { defaultValue: 'host and port required' });
    if (type === 'http') return t('nd.needUrl', { defaultValue: 'url required' });
    if (type === 'k8s') return t('nd.needNamespace', { defaultValue: 'namespace required' });
    if (type === 'proxmox') return t('nd.needPveNode', { defaultValue: 'PVE node name required' });
    if (type === 'system') return t('nd.needSystemHost', { defaultValue: 'host required (or set manual.ip)' });
    return '';
  };

  // Host fallback: tcp + proxmox both accept a blank host iff manual.ip is
  // set (the adapter reads it). The form mirrors that, so a user with a
  // pre-filled manual.ip can submit by typing just the port.
  const manualIp: string = node.meta?.manual?.ip ?? '';
  const valid = () => {
    if (type === 'tcp') {
      const hostOk = !!f.host.trim() || !!manualIp;
      return hostOk && !!f.port.trim() && !Number.isNaN(Number(f.port));
    }
    if (type === 'http') return !!f.url.trim();
    if (type === 'k8s') return !!f.namespace.trim();
    if (type === 'proxmox') return !!f.pveNode.trim();
    if (type === 'system') {
      // system probe: host blank ok iff manual.ip set (adapter fallback). Port
      // is optional too — adapter defaults to 9100.
      return !!f.host.trim() || !!manualIp;
    }
    return false;
  };

  // buildProbe takes the form's fields; remap pveNode → node so the existing
  // helper keeps working without a signature change.
  const currentBuilt = () => {

    const policy = f.freshness ? { freshnessMultiplier: f.freshness } : {};
    // Editing validity alone must not drop adapter-specific settings.
    if (probe && probe.type === type && Object.keys(initial).every(k => k === "freshness" || f[k] === initial[k])) {
      const { freshnessMultiplier, ...rest } = probe;
      return { ...rest, ...policy };
    }
    return { ...buildProbe(type, { ...f, node: f.pveNode }), ...policy };
  };

  const runTest = async () => {
    if (!valid()) { setMsg(validationMsg()); return; }
    setMsg(''); setTest('running');
    try { setTest(await testProbe(node.id, currentBuilt())); }
    catch (e: any) { setTest({ status: 'err', message: e?.message || 'test failed' }); }
  };
  // Patch shape differs by aspect: infra writes the root probe key; a
  // software probe writes one entry into softwareProbes (the PATCH route
  // merges sibling software-probe entries). Null removes either.
  const save = async () => {
    if (!valid()) { setMsg(validationMsg()); return; }
    if (isInfra && (serviceType(node.type) || softwareIds(node).some(customId))) {
      const match = newDuplicate(node.meta, { ...node.meta, probe: currentBuilt() })?.find(id => id !== "infra");
      if (match) { setMsg(t("sw.duplicateCheck", { name: program(node, match)?.name ?? match })); return; }
    }
    setMsg(''); setBusy(true);
    const patch = isInfra
      ? { meta: { probe: currentBuilt() } }
      : { meta: { softwareProbes: { [aspect]: currentBuilt() } } };
    try {
      await updateNode(node.id, patch);
      setJustSaved(true);
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current);
      savedTimerRef.current = setTimeout(() => setJustSaved(false), 1800);
    } catch (e) { console.error(e); } finally { setBusy(false); }
  };
  const remove = async () => {
    const patch = isInfra
      ? { meta: { probe: null } }
      : { meta: { softwareProbes: { [aspect]: null } } };
    try { await updateNode(node.id, patch); }
    catch (e) { console.error(e); }
  };

  // Plain placeholder — host accepts an IP OR a hostname (the adapter just
  // hands it to net.Socket / fetch). manual.ip is just one source; the
  // "use node IP" chip next to the input makes the fallback explicit so the
  // placeholder stays clean.
  const hostPh = manualIp || 'host or IP';
  // "Use node IP" chip — wired only when manual.ip is set. Clicking it pastes
  // manual.ip into the host field; explicit beats relying on a placeholder.
  const useNodeIp = (key: 'host') => () => { if (manualIp) setF({ ...f, [key]: manualIp }); };

  // Restrict the type dropdown to what makes sense for this card (e.g. host
  // → system/tcp/http). If a saved probe happens to
  // use a type that's no longer allowed (schema tightened, hand-edited DB
  // row), keep that type in the list so the operator can see and change it
  // rather than silently dropping it.
  const allowed = allowedProbeTypesFor(node, aspect);
  const typeOptions = (allowed.includes(type) ? allowed : [...allowed, type])
    .map((p) => ({ value: p, label: p }));

  return (
    <div className="probe-form">
      <div className="probe-form-grid">
        <ProbeField label="type">
          <Dropdown
            value={type}
            onChange={setType}
            options={typeOptions}
            ariaLabel={t('nd.probeTypeAria', { defaultValue: 'probe type' })}
            className="probe-type-dropdown"
          />
        </ProbeField>
        {type === 'tcp' && (
          <>
            <ProbeField label="host">
              <input className="probe-input" placeholder={hostPh} value={f.host} onChange={(e) => setF({ ...f, host: e.target.value })} />
              {manualIp && (
                <button type="button" className="probe-chip" onClick={useNodeIp('host')} title={t('nd.useNodeIp', { defaultValue: "use this node's IP" })}>
                  {t('nd.useNodeIp', { defaultValue: "use node IP" })}
                </button>
              )}
            </ProbeField>
            <ProbeField label="port">
              <input className="probe-input" placeholder="443" inputMode="numeric" value={f.port} onChange={(e) => setF({ ...f, port: e.target.value })} />
            </ProbeField>
          </>
        )}
        {type === 'http' && (
          <>
            <ProbeField label="url">
              <input className="probe-input" placeholder="https://…" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} />
            </ProbeField>
            <ProbeField label={t('nd.httpExpectLbl', { defaultValue: 'expect' })}>
              <input className="probe-input" placeholder={t('nd.httpExpectPh', { defaultValue: 'optional substring' })} value={f.expect} onChange={(e) => setF({ ...f, expect: e.target.value })} />
            </ProbeField>
          </>
        )}
        {type === 'k8s' && (
          <ProbeField label="namespace">
            <input className="probe-input" placeholder={node.name} value={f.namespace} onChange={(e) => setF({ ...f, namespace: e.target.value })} />
          </ProbeField>
        )}
        {type === 'proxmox' && (
          <>
            <ProbeField label={t('nd.pveNodeLbl', { defaultValue: 'PVE node' })}>
              <input className="probe-input" placeholder="pve" value={f.pveNode} onChange={(e) => setF({ ...f, pveNode: e.target.value })} />
            </ProbeField>
            <ProbeField label="host">
              <input className="probe-input" placeholder={hostPh} value={f.host} onChange={(e) => setF({ ...f, host: e.target.value })} />
              {manualIp && (
                <button type="button" className="probe-chip" onClick={useNodeIp('host')} title={t('nd.useNodeIp', { defaultValue: "use this node's IP" })}>
                  {t('nd.useNodeIp', { defaultValue: "use node IP" })}
                </button>
              )}
            </ProbeField>
          </>
        )}
        {type === 'system' && (
          <>
            <ProbeField label="host">
              <input className="probe-input" placeholder={hostPh} value={f.host} onChange={(e) => setF({ ...f, host: e.target.value })} />
              {manualIp && (
                <button type="button" className="probe-chip" onClick={useNodeIp('host')} title={t('nd.useNodeIp', { defaultValue: "use this node's IP" })}>
                  {t('nd.useNodeIp', { defaultValue: "use node IP" })}
                </button>
              )}
            </ProbeField>
            <ProbeField label="port">
              <input className="probe-input" placeholder="9100" inputMode="numeric" value={f.port} onChange={(e) => setF({ ...f, port: e.target.value })} />
            </ProbeField>
          </>
        )}
        <FreshnessField value={f.freshness} onChange={freshness => setF({ ...f, freshness })} />
      </div>
      {test && (
        <div className={`probe-test ${test === 'running' ? '' : `probe-test--${test.status}`}`}>
          {test === 'running'
            ? t('nd.testing', { defaultValue: 'testing…' })
            : `${test.status}${typeof test.latencyMs === 'number' ? ` · ${test.latencyMs}ms` : ''}${test.message ? ` · ${test.message}` : ''}`}
        </div>
      )}
      {msg && <div className="probe-msg">{msg}</div>}
      <div className="probe-actions">
        <button className="probe-btn" onClick={runTest}>{t('nd.testConnection', { defaultValue: 'test' })}</button>
        {probe && (
          <button className="probe-btn probe-btn--danger" onClick={remove}>{t('nd.removeMonitoring', { defaultValue: 'remove' })}</button>
        )}
        <span className="probe-spacer" />
        <button
          className={`probe-btn probe-btn--save ${justSaved ? 'probe-btn--saved' : ''}`}
          onClick={save}
          disabled={busy || justSaved}
        >
          {justSaved
            ? t('nd.savedMonitoring', { defaultValue: 'monitoring saved ✓' })
            : busy
              ? t('nd.savingMonitoring', { defaultValue: 'saving monitoring…' })
              : t('nd.saveMonitoring', { defaultValue: 'save monitoring' })}
        </button>
      </div>
    </div>
  );
}

// Probe controls inside the current infrastructure type’s detail panel.
export function MonitoringSlot({ node, updateNode, aspect = 'infra' }: { node: any; updateNode: any; aspect?: string }) {
  const { t } = useTranslation();
  return (
    <div className="gallery-detail-monitoring">
      <div className="gallery-detail-fields-h">{t('nd.galleryMonitoring', { defaultValue: 'Monitoring' })}</div>
      <ProbeControl node={node} updateNode={updateNode} aspect={aspect} />
    </div>
  );
}

export function NodeDetail({ activeTags, onToggleFilter, branch, onBranchChange, onBranchPick, tab, onTab, editor, closeEditor, onLink, onRemoveEdge, nodeId, onJumpNode, onOpenRunbook, onIdChange, onOpenInfraGallery, onOpenSoftwareGallery }) {
  const { t } = useTranslation();
  const { NODES, RUNBOOKS, runbookLoading, runbookError, retryRunbooks, EDGES, archivedNodes, getOverride, setOverride, updateNode, renameNode } = useSorack();
  const node = NODES[nodeId];

  // ★ All hooks must run unconditionally before any early return — otherwise
  // a node transition (idAuto ↔ normal, or missing → present) changes the
  // hook count between renders and React throws "Rendered fewer hooks…",
  // which blanks the whole panel. Keep the hooks block above ALL returns.
  const [idError, setIdError] = useStateD(false);
  const noteId = node?.uid ? "uid:" + node.uid : nodeId;
  const [override, setOv] = useStateD(() => getOverride(noteId, 'description'));
  const [editing, setEditing] = useStateD(false);
  const [draft, setDraft] = useStateD(override ?? node?.description ?? '');
  useEffectD(() => {
    setIdError(false);
    const existing = getOverride(noteId, 'description') ?? getOverride(nodeId, 'description');
    if (node?.uid && existing != null && getOverride(nodeId, 'description') != null) {
      setOverride(noteId, 'description', existing);
      setOverride(nodeId, 'description', null);
    }
    setOv(existing);
    setDraft(existing ?? node?.description ?? '');
    setEditing(false);
  }, [nodeId, noteId, node?.description]);
  // Keep the overview short. The toggle exposes empty fields for editing.
  const [showAll, setShowAll] = useStateD(false);
  if (!node) return null;
  // Fresh placeholder (meta.idAuto) — take the user through a 4-field setup
  // (name / id / type / software). The normal detail body returns once
  // renameNode commits and idAuto drops.
  if (node.meta?.idAuto) {
    return <NewNodeSetup node={node} updateNode={updateNode} renameNode={renameNode} allNodes={[...Object.values(NODES), ...archivedNodes]} onIdChange={onIdChange} />;
  }
  const allChildren = (node.children || []).map(id => NODES[id]).filter(Boolean);
  const branchRoot = branch?.root === node.id;
  const platformOnly = branchRoot && branch?.platform;
  const canBrowse = (branchRoot || allChildren.length > 0) && (!branch || branchRoot);
  const namespace = canonicalType(node.type) === "k8s_namespace";
  const isService = child => canonicalType(child.type) === "k8s_service";
  const services = namespace ? allChildren.filter(isService) : [];
  const children = namespace ? allChildren.filter(child => !isService(child)) : allChildren;

  // Descendants can't be this node's parent: it would make a cycle, and a
  // subtree already moves with its root (drag-reparent on the map). So the
  // parent dropdown lists everything EXCEPT self + descendants.
  const descendantIds = new Set<string>();
  {
    const stack = [...(node.children || [])];
    while (stack.length) {
      const id = stack.pop();
      if (!id || descendantIds.has(id)) continue;
      descendantIds.add(id);
      const c = NODES[id];
      if (c?.children) stack.push(...c.children);
    }
  }

  // Phase 3D relationships: non-tree edges touching this node, split into
  // outgoing (this node → other) and incoming (other → this node) so the
  // direction of "depends/mounts/routes" reads correctly. The map only
  // shows these on selection-focus; here they're always spelled out, with
  // click-to-jump + a delete affordance.
  const relOut = (EDGES || []).filter((e) => e.sourceId === nodeId && e.type !== 'contains' && NODES[e.targetId]);
  const relIn  = (EDGES || []).filter((e) => e.targetId === nodeId && e.type !== 'contains' && NODES[e.sourceId]);

  // Description editor + showAll hooks live at the top of the function so
  // their order is stable across idAuto transitions (see ★ note above).
  const value = override ?? node.description ?? '';

  // Active issues surfaced from observed (collector-owned) data: a failed
  // probe, or any not-ready k8s workload. Replaces the old always-empty stub.
  const obsHealth = node.meta?.observed?.health;
  const issues: string[] = [];
  const failures = node.meta?.maintenance ? [] : softwareIds(node).filter(id => {
    const check = node.currentHealth?.checks[id];
    return check?.reason === "result" && check.status === "err";
  });
  const infra = node.currentHealth?.checks.infra;
  const liveInfra = !node.currentHealth || infra?.reason === "result";
  if (liveInfra && obsHealth?.status === 'err') issues.push(obsHealth.message || 'probe failed');
  for (const w of (liveInfra && node.meta?.observed?.k8s?.workloads || [])) {
    if (w.status === 'err' || w.status === 'warn') issues.push(`${w.name} · ${w.status}`);
  }

  const linkCount = relOut.length + relIn.length;
  const documentCount = node.runbooks?.filter(id => RUNBOOKS[id]).length ?? 0;
  const parent = NODES[node.parentId];
  return (
    <>
      {!editor && <TagsEditor key={noteId} node={node} activeTags={activeTags} onToggleFilter={onToggleFilter} />}
      <div className="sheet-tabs" role="group" aria-label={node.name}>
        {['summary', ...(canBrowse ? ['children'] : []), 'links', 'docs'].map(key => (
          <button key={key} aria-pressed={key === tab} onClick={() => onTab(key)}>
            {t(key === "children" ? "branch.children" : key === 'docs' ? 'runbook.title' : `topology.${key}`)}
            {key === 'links' && <span>{linkCount}</span>}
            {key === 'docs' && documentCount > 0 && <span>{documentCount}</span>}
          </button>
        ))}
      </div>

      {branch && !branchRoot && <button className="branch-back sw-link" onClick={() => window.history.back()}>
        {t("branch.back")}
      </button>}
      {tab === "children" && canBrowse && <BranchList
        rows={descendantRows(NODES, node.id, platformOnly)} nodes={NODES}
        branch={branch} onChange={onBranchChange} onPick={onBranchPick} />}
      {tab === 'summary' && <>
        {(failures.length > 0 || issues.length > 0) && (
          <section className="nd-warn nd-overview-alert">
            <div className="nd-warn-h">
              <strong>{failures.length ? t("nd.softwareIssues", { count: failures.length }) : t("nd.activeIssues")}</strong>
              {failures.length > 0 && infra?.reason === "result" && (
                <span>{t(serviceType(node.type) ? "sw.baseCheck" : "nd.aspectInfra")} · {t("status." + infra.status)}</span>
              )}
            </div>
            {failures.map(id => (
              <button type="button" key={id} onClick={() => onOpenSoftwareGallery?.(id, "monitor")}>
                <CardIcon mode="software" softwareNode={node} id={id} size={18} />
                <strong>{program(node, id)?.name ?? id}</strong>
                <span>{t("nd.viewCheck")} ›</span>
              </button>
            ))}
            {issues.map((w, i) => <div key={i} className="nd-warn-line">{w}</div>)}
          </section>
        )}
        {/* B-3: StatusLine reads infra + software observed bags. The ⚙ entry
            point routes to the corresponding gallery — infra (current type)
            or software (the picked swId). Pill row under the line picks the
            primary aspect (writes meta.statusPrimary). */}
        <StatusLine
          node={node}
          updateNode={updateNode}
          onOpenSettings={(aspect) => {
            if (aspect === 'infra') onOpenInfraGallery?.(node.kind || node.type);
            else onOpenSoftwareGallery?.(aspect, 'monitor');
          }}
        />

        {serviceType(node.type) && node.currentHealth?.primary && node.currentHealth.primary !== "infra" && <div className="sw-secondary-base">
          <strong>{t("sw.baseCheck")}</strong>
          <span className="sw-reason">{checkDetail(node.meta.probe, obsHealth, infra, t)}</span>
          <span className="sw-state" style={{ color: toneColor(infra?.status ?? "unmonitored") }}>
            {t("status." + (infra?.status ?? "unmonitored"))}
          </span>
        </div>}
        {namespace && <NamespaceTier key={"tier:" + node.id} node={node} updateNode={updateNode} />}
        {!!services.length && <NamespaceServices key={node.id} services={services} onJumpNode={onJumpNode} />}
        <SoftwareSections node={node} updateNode={updateNode} showAll={showAll}
          onConfigureSoftware={onOpenSoftwareGallery} />

        {/* Summary widgets (gauges / counts) sit up top: the live observed state
            is the point of the panel. The detailed workload list goes BELOW the
            spec. Self-hide until their source has data. */}
        <TypeWidgets node={node} only={['gauges', 'countGrid']} />

        <section className="nd-section">
          <div className="nd-section-h">
            <span>{t('nd.spec')}</span>
            <button className="nd-spec-toggle" onClick={() => setShowAll((s) => !s)}>
              {showAll ? t('nd.collapseEmpty', { defaultValue: 'hide empty' }) : t('nd.showAllFields', { defaultValue: 'show all' })}
            </button>
          </div>
          <div className="specs">
            {/* Status now lives in the top status line (see StatusLine); name +
                type live in the sheet header. Parent + type fields sit here. */}
            <EditableSpecRow
              k={t('nodeForm.parent')}
              value={node.parentId || ''}
              display={node.parentId ? (NODES[node.parentId]?.name || node.parentId) : t('nodeForm.parentNone')}
              onSave={(v) => updateNode(node.id, { parentId: v || null })}
              renderEditor={(draft, _setDraft, commit, cancel) => {
                // Custom Dropdown (vs native <select>): shows the type icon
                // alongside each candidate, and the id as a muted secondary
                // string so same-named nodes are distinguishable. The picker
                // excludes self + descendants (would form a parent cycle).
                const opts = [
                  { value: '', label: t('nodeForm.parentNone') as string },
                  ...Object.values(NODES)
                    .filter((n: any) => n.id !== node.id && !descendantIds.has(n.id))
                    .sort((a: any, b: any) => (a.name || a.id).localeCompare(b.name || b.id))
                    .map((n: any) => ({
                      value: n.id,
                      label: n.name || n.id,
                      description: n.id,
                      icon: <NodeIcon node={n} />,
                    })),
                ];
                return (
                  <Dropdown
                    value={draft ?? ''}
                    onChange={(v) => commit(v)}
                    options={opts}
                    ariaLabel={t('nodeForm.parent') as string}
                    className="spec-v-dropdown"
                    // Dismiss (click outside / Esc) exits edit mode — without
                    // this the row stayed in editing state even after the
                    // menu closed, and Esc bubbled up to close the whole sheet.
                    onClose={cancel}
                  />
                );
              }}
            />
            <EditableSpecRow k={t("archive.id")} value={node.id} onSave={async v => {
              try {
                if (!v.trim()) throw new Error("missing id");
                const id = await renameNode(node.id, node.name, { nextId: v.trim() });
                setIdError(false);
                onIdChange?.(id);
              } catch (e) { setIdError(true); throw e; }
            }} />
            {idError && <p role="alert" className="nd-setup-err">{t("archive.idError")}</p>}

            {/* Type-specific spec rows merged in right after parent, driven by
                the schema in node-detail-schema.ts. showAll renders the full
                type template (empty fields included). */}
            <TypeSpecRows node={node} updateNode={updateNode} showAll={showAll} />
          </div>
        </section>



        {/* Detailed workload list sits below the spec (point 5) — it's the long,
            drill-down view, not a glanceable summary. */}
        <TypeWidgets node={node} only={['workloadList']} />



        <section className="nd-section">
          <div className="nd-section-h">
            <span>{t('nd.notes')}</span>
          </div>
          {editing ? (
            <div className="nd-desc">
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                rows={4}
                style={{ width: '100%', background: 'var(--surface-1)', color: 'var(--fg-1)', border: '1px solid var(--border-strong)', borderRadius: 'var(--radius-sm)', padding: 10, fontFamily: 'var(--sans)', fontSize: 14, lineHeight: 1.5, outline: 'none', resize: 'vertical' }}
                autoFocus
              />
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 8 }}>
                <button style={{ padding: '6px 12px', fontFamily: 'var(--mono)', fontSize: 12, color: 'var(--fg-3)', border: '1px solid var(--border)', borderRadius: 3, minWidth: 0, minHeight: 0 }} onClick={() => { setDraft(value); setEditing(false); }}>{t('action.cancel')}</button>
                <button style={{ padding: '6px 12px', fontFamily: 'var(--mono)', fontSize: 12, fontWeight: 600, background: 'var(--primary)', color: 'var(--on-primary)', borderRadius: 3, minWidth: 0, minHeight: 0 }} onClick={() => { setOverride(noteId, 'description', draft); setOv(draft); setEditing(false); }}>{t('action.save')}</button>
              </div>
            </div>
          ) : (
            <div className={`nd-desc ${!value ? 'nd-desc--empty' : ''}`} onClick={() => setEditing(true)}>
              {value || t('nd.descEmpty')}
            </div>
          )}
        </section>
      </>}

      {tab === 'links' && (editor
        ? <ConnectionEditor key={editor.edge?.id ?? JSON.stringify([editor.nodeId, editor.targetId, editor.type])} session={editor} onClose={closeEditor}
            onEdit={onLink} onDelete={onRemoveEdge} />
        : <ConnectionList outgoing={relOut} incoming={relIn} onEdit={onLink} onDelete={onRemoveEdge} onJump={onJumpNode} />)}
      {tab !== 'docs' && tab !== 'children' && !editor && <>
        {tab === 'summary' && linkCount > 0 && (
          <section className="nd-section">
            <div className="nd-section-h">
              <span>{t('topology.links')} <span className="nd-section-c">{linkCount}</span></span>
              <button className="nd-link-action" onClick={() => onTab('links')}>{t('topology.showAll')} ›</button>
            </div>
            <div className="nd-rels">
              {relOut.map((e) => {
                const other = NODES[e.targetId];
                const pg = other.meta?.softwareSettings?.postgresql?.edgeIds?.includes(e.id)
                  && softwareField(other, 'postgresql', 'pgVersion');
                const last = other.meta?.observed?.software?.postgresql;
                return (
                  <div key={`out-${e.id}`} className="nd-rel">
                    <span className={`nd-rel-verb nd-rel-verb--${e.type}`}>{t(`edgeActions.relation.${e.type}`, { defaultValue: e.type })}</span>
                    <span title={t('topology.outgoing')}>→</span>
                    <button className="nd-rel-node" onClick={() => onJumpNode(e.targetId)}>
                      <span className="nd-child-icon"><NodeIcon node={other} /></span>
                      <span className="nd-child-name">{other.name}
                        {pg?.value && <small className="sw-linked"
                          title={pg.mode === 'auto' && last?.pgCheckedAt ? new Date(last.pgCheckedAt).toLocaleString() : undefined}>
                          PostgreSQL {String(pg.value)} · {t(pg.mode === 'auto' && (other.currentHealth?.checks.postgresql?.status ?? last?.health?.status) !== 'ok'
                            ? 'pg.checked' : 'sw.mode.' + pg.mode)}
                        </small>}
                      </span>
                      <StatusDot status={other.status} />
                    </button>
                  </div>
                );
              })}
              {relIn.map((e) => {
                const other = NODES[e.sourceId];
                return (
                  <div key={`in-${e.id}`} className="nd-rel nd-rel--in">
                    <button className="nd-rel-node" onClick={() => onJumpNode(e.sourceId)}>
                      <span className="nd-child-icon"><NodeIcon node={other} /></span>
                      <span className="nd-child-name">{other.name}</span>
                      <StatusDot status={other.status} />
                    </button>
                    <span title={t('topology.incoming')}>←</span>
                    <span className={`nd-rel-verb nd-rel-verb--${e.type}`}>{t(`edgeActions.relation.${e.type}`, { defaultValue: e.type })}</span>
                  </div>
                );
              })}
            </div>
          </section>
        )}
        {tab === 'links' && parent && (
          <section className="nd-section">
            <div className="nd-section-h">{t('topology.parent')}</div>
            <button className="nd-child" onClick={() => onJumpNode(parent.id)}>
              <span className="nd-child-icon"><NodeIcon node={parent} /></span>
              <span className="nd-child-name">{parent.name}</span>
              <span className="nd-child-kind">{kindLabelForType(parent.kind)}</span>
              <StatusDot status={parent.status} />
            </button>
          </section>
        )}
        {children.length > 0 && (
          <section className="nd-section">
            <div className="nd-section-h">
              <span>{t('nd.contains')} <span className="nd-section-c">{children.length}</span></span>
            </div>
            <div className="nd-children">
              {children.map(c => (
                <button key={c.id} className="nd-child" onClick={() => onJumpNode(c.id)}>
                  <span className="nd-child-icon"><NodeIcon node={c} /></span>
                  <span className="nd-child-name">{c.name}</span>
                  <span className="nd-child-kind">{kindLabelForType(c.kind)}</span>
                  <StatusDot status={c.status} />
                </button>
              ))}
            </div>
          </section>
        )}
      </>}

      {tab === 'docs' && <>
        <section className="nd-section">
          <div className="nd-section-h">
            <span>{t('nd.relatedRunbooks')}</span>
            <button disabled={runbookLoading || runbookError} className="rw-add-node" data-testid="node-new-runbook" onClick={() => onOpenRunbook(null, node.id)}>＋ {t('runbook.ui.new')}</button>
          </div>
          {runbookError ? <p className="nd-empty" role="alert">{t('runbook.ui.loadError')} <button onClick={retryRunbooks}>{t('runbook.ui.retry')}</button></p>
            : runbookLoading ? <p className="nd-empty">{t('runbook.ui.loading')}</p>
            : !node.runbooks?.some(rid => RUNBOOKS[rid]) && <p className="nd-empty">{t('topology.emptyDocs')}</p>}
          <div className="nd-runbooks">
            {node.runbooks?.map(rid => {
              const rb = RUNBOOKS[rid]; if (!rb) return null;
              return (
                <button key={rid} className="nd-runbook" onClick={() => onOpenRunbook(rid)}>
                  <span className="nd-rb-cat">{t(`runbook.category.${rb.category}`)}</span>
                  <span className="nd-rb-title">{rb.title}</span>
                  {rb.category !== 'sop' && rb.category !== 'design_doc' && (
                    <span className={`nd-rb-state nd-rb-state--${rb.state}`}>{t(`runbook.state.${rb.state}`)}</span>
                  )}
                </button>
              );
            })}
          </div>
        </section>
        <RelatedDecisions node={node} />
      </>}
    </>
  );
}

// ── Where a value came from ──────────────────────────────────────────
// sorack has no field for most of what a sync writes, so the operator sees a
// sentence on screen with no box to have typed it into and no way to change
// it. The question that produced this was literally "how is this in here?
// sorack doesn't seem to have a feature for adding descriptions".
//
// Same idea as the `(env)` marker on git config fields: when something else
// owns a value, say so rather than leaving a read-only-looking field
// unexplained. The difference is that env-pinned fields cannot be edited at
// all, while these can — the next sync will simply put them back. So the
// wording is "may be overwritten", not "cannot be changed", because the
// second would be false and the operator would find that out the hard way.
function SyncedBy({ node }: { node: any }) {
  const { t } = useTranslation();
  const by = node?.meta?.syncedBy;
  if (typeof by !== "string" || !by) return null;
  return (
    <span className="nd-synced-by" title={t("nd.syncedByHint", {
      source: by,
      defaultValue: "Written by {{source}}. Edits here may be replaced on its next run.",
    })}>
      {t("nd.syncedBy", { source: by, defaultValue: "from {{source}}" })}
    </span>
  );
}

// ── Related decisions ────────────────────────────────────────────────
// Why this node is here, linking out to the ADR that decided it.
//
// Links only, deliberately — no free-text field in sorack for the reasoning
// itself. The decision lives in one place, in the repository that owns it and
// where it is reviewed; a box here would be a second home for the same fact,
// and two homes diverge. That is the same rule as `manual` values shadowing
// observed ones: whoever owns a fact should be the only one writing it down.
//
// Self-hiding. A node with no decisions attached shows nothing rather than an
// empty "related decisions" heading, which reads as "there are none" when it
// usually means nobody has linked them yet.
function RelatedDecisions({ node }: { node: any }) {
  const { t } = useTranslation();
  const raw = node?.meta?.adr;
  const items = (Array.isArray(raw) ? raw : []).filter(
    (a: any) => a && typeof a === "object" && typeof a.id === "string" && a.id,
  );
  if (items.length === 0) return null;
  return (
    <section className="nd-section">
      <div className="nd-section-h">
        <span>
          {t("nd.relatedDecisions", { defaultValue: "Related decisions" })}{" "}
          <span className="nd-section-c">{items.length}</span>
        </span>
        <SyncedBy node={node} />
      </div>
      <div className="nd-adr-list">
        {items.map((a: any) => {
          const label = typeof a.title === "string" && a.title ? a.title : a.id;
          // A link only when there is somewhere to go. A dead anchor claims
          // the decision is one click away when it is not, and the repository
          // holding these is usually private.
          return typeof a.url === "string" && /^https?:\/\//.test(a.url) ? (
            <a key={a.id} className="nd-adr" href={a.url} target="_blank" rel="noreferrer">
              <span className="nd-adr-id">{a.id}</span>
              <span className="nd-adr-title">{label}</span>
            </a>
          ) : (
            <span key={a.id} className="nd-adr nd-adr--plain">
              <span className="nd-adr-id">{a.id}</span>
              <span className="nd-adr-title">{label}</span>
            </span>
          );
        })}
      </div>
    </section>
  );
}

