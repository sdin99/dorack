import { useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Dropdown } from "@/components/Dropdown";
import { NodeIcon } from "@/components/icons/NodeIcon";
import "./BulkBar.css";

export interface BulkTarget { id: string; name: string; path: string; dimmed: boolean; node: any }

interface Props {
  targets: BulkTarget[];
  // Selected nodes that no longer exist and were taken out of the selection.
  gone: number;
  availableTags: string[];
  parents: { id: string; name: string }[];
  onClear: () => void;
  onRemove: (id: string) => void;
  onAddTag: (tag: string) => void;
  onReparent: (parentId: string | null) => void;
  onArchive: () => void;
}

const root = "__root__";

// Acts on several nodes at once. The list is exactly what the actions use,
// including nodes a tag filter has faded or a folded branch has hidden.
export function BulkBar({ targets, gone, availableTags, parents, onClear, onRemove, onAddTag, onReparent, onArchive }: Props) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const listId = useId();
  // A row can disappear under the focus when its node is archived elsewhere.
  const focused = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (!focused.current || focused.current.isConnected) return;
    focused.current = null;
    if (document.activeElement === document.body) toggle.current?.focus();
  }, [targets]);
  return <div className="bulk-bar" role="region" aria-label={t("bulk.title")} onKeyDown={e => {
    if (e.key !== "Escape" || !open || e.nativeEvent.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    setOpen(false);
    toggle.current?.focus();
  }}>
    {open && <div className="bulk-list" id={listId} onFocus={e => { focused.current = e.target; }}
      onBlur={e => { if (e.target.isConnected) focused.current = null; }}>
      <ul aria-label={t("bulk.targets")}>{targets.map(({ id, name, path, dimmed, node }) => <li key={id}>
        <NodeIcon node={node} />
        <span><strong>{name}</strong>
          <small>{path || t("archive.top")}{name !== id && " · " + id}{dimmed && <em> · {t("bulk.dimmed")}</em>}</small></span>
        <button type="button" aria-label={t("bulk.remove", { name })} title={t("bulk.remove", { name })} onClick={e => {
          const row = e.currentTarget.closest("li")!;
          (row.nextElementSibling ?? row.previousElementSibling)?.querySelector("button")?.focus();
          onRemove(id);
        }}>×</button>
      </li>)}</ul>
    </div>}
    {gone > 0 && <p className="bulk-gone" role="status">{t("bulk.gone", { count: gone })}</p>}
    <div className="bulk-actions">
      <strong className="bulk-count">{t("bulk.selected", { count: targets.length })}</strong>
      <button ref={toggle} type="button" className="bulk-toggle" data-testid="bulk-targets" aria-expanded={open}
        aria-controls={open ? listId : undefined} onClick={() => setOpen(!open)}>{t(open ? "bulk.hide" : "bulk.show")}</button>
      <span className="bulk-buttons">
        <Dropdown value="" placeholder={t("bulk.addTag")} ariaLabel={t("bulk.addTag")} className="bulk-picker"
          disabled={!availableTags.length} options={availableTags.map(tag => ({ value: tag, label: tag }))}
          onChange={tag => tag && onAddTag(tag)} />
        <Dropdown value="" placeholder={t("bulk.reparent")} ariaLabel={t("bulk.reparent")} className="bulk-picker"
          options={[{ value: root, label: t("bulk.toRoot") }, ...parents.map(n => ({ value: n.id, label: n.name }))]}
          onChange={id => id && onReparent(id === root ? null : id)} />
        <button type="button" onClick={onArchive}>{t("archive.action")}</button>
        <button type="button" className="bulk-bar-clear" onClick={onClear}>{t("bulk.clear")}</button>
      </span>
    </div>
  </div>;
}
