import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Dropdown } from "@/components/Dropdown";
import type { ApiRunbook } from "@/lib/data-source/api";

export const categories = ["task", "sop", "incident", "postmortem", "design_doc"] as const;
export const statuses = ["planned", "in_progress", "completed", "rolled_back"] as const;
export const hasStatus = (category: ApiRunbook["category"]) => category !== "sop" && category !== "design_doc";

// Small inline SVGs keep us off another icon dep. Each one's viewBox lines up
// so the group header chip column stays uniform.
export const CategoryIcon = ({ cat }: { cat: string }) => {
  switch (cat) {
    case "task":
      return <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><rect x="2.5" y="2.5" width="11" height="11" rx="1.5" /><path d="M5 8.5l2 2 4-4" /></svg>;
    case "sop":
      return <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M4 2h6l3 3v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z" /><path d="M10 2v3h3" /></svg>;
    case "incident":
      return <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M8 1.5L1.5 14h13L8 1.5z" /><path d="M8 6v4M8 11.5v.5" /></svg>;
    case "postmortem":
      return <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><circle cx="8" cy="8" r="6" /><path d="M8 4.5v4M8 11v.5" /></svg>;
    case "design_doc":
      return <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M3 13.5V12l8-8 1.5 1.5-8 8H3z" /><path d="M10 4l1.5-1.5L13 4l-1.5 1.5" /></svg>;
    default:
      return null;
  }
};

const paths = {
  plus: "M4 10h12M10 4v12", back: "M17 10H3m6-6-6 6 6 6",
  panels: "M3 3h14v14H3zM8 3v14", search: "M14 8.5a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0Zm-1.5 4L17 17",
  tune: "M4 3v6m0 4v4M10 3v2m0 4v8m6-14v9m0 4v1M2 11h4m2-4h4m2 7h4",
  edit: "M3 17l4-1L17 6l-3-3L4 13zM12 5l3 3M10 17h7",
  copy: "M7 7h10v10H7zM4 13H3V3h10v1",
  link: "M8 6l2.5-2.5a4.2 4.2 0 0 1 6 6L14 12M6 8l-2.5 2.5a4.2 4.2 0 0 0 6 6L12 14M7 13l6-6",
  trash: "M3 5h14M8 3h4M5 5l1 12h8l1-12M9 8v6m2-6v6",
  close: "M5 5l10 10M5 15 15 5", next: "M7 5l5 5-5 5",
  list: "M7 5h10M7 10h10M7 15h10M3 5h.5M3 10h.5M3 15h.5",
};
export function Glyph({ name }: { name: keyof typeof paths }) {
  return <svg width="17" height="17" viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}

export function CopyButton({ label, value, link }: { label: string; value: () => string; link?: boolean }) {
  const { t } = useTranslation();
  const [result, setResult] = useState("");
  useEffect(() => {
    if (!result) return;
    const timer = window.setTimeout(() => setResult(""), 2000);
    return () => clearTimeout(timer);
  }, [result]);
  return <button type="button" className="rw-btn rw-copy" aria-live="polite" onClick={async event => {
    const button = event.currentTarget;
    const text = value();
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
      else {
        // Clipboard API is unavailable on HTTP LAN installations.
        const input = document.createElement("textarea");
        input.style.position = "fixed";
        input.style.opacity = "0";
        input.value = text;
        (button.closest("dialog") ?? document.body).append(input);
        input.select();
        try { if (!document.execCommand("copy")) throw new Error(); }
        finally { input.remove(); button.focus(); }
      }
      setResult(t("runbook.ui.copied"));
    } catch { setResult(t("runbook.ui.copyError")); }
  }}><Glyph name={link ? "link" : "copy"} />{result || label}</button>;
}

export function Modal({ title, children, onCancel, wide, sheet }: {
  title: string; children: ReactNode; onCancel: () => void; wide?: boolean; sheet?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const { t } = useTranslation();
  const pressedOutside = useRef(false);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    // Close while still connected so the browser restores the opener's focus.
    return () => dialog.close();
  }, []);
  function outside(event: React.MouseEvent<HTMLDialogElement>) {
    if (event.target !== event.currentTarget) return false;
    const rect = event.currentTarget.getBoundingClientRect();
    return event.clientX < rect.left || event.clientX >= rect.right ||
      event.clientY < rect.top || event.clientY >= rect.bottom;
  }
  return <dialog className={"rw-dialog" + (wide ? " rw-wide" : "") + (sheet ? " rw-sheet" : "")} ref={ref} aria-label={title}
    onPointerDown={event => { pressedOutside.current = outside(event); }}
    onPointerCancel={() => { pressedOutside.current = false; }}
    onClick={event => {
      if (pressedOutside.current && outside(event)) onCancel();
      pressedOutside.current = false;
    }}
    onCancel={event => { event.preventDefault(); onCancel(); }}>
    <header><h2>{title}</h2><button aria-label={t("runbook.ui.close")} onClick={onCancel}><Glyph name="close" /></button></header>
    {children}
  </dialog>;
}

export type RefOption = { id: string; label: string };
export function RefsRow({ label, ids, options, onChange, onJump }: {
  label: string; ids: string[]; options: RefOption[];
  onChange: (ids: string[]) => void; onJump?: (id: string) => void;
}) {
  const { t } = useTranslation();
  const available = options.filter(o => !ids.includes(o.id));
  return <div className="rw-refs"><span>{label}</span>
    {ids.map(id => {
      const item = options.find(o => o.id === id);
      const name = item?.label ?? id;
      return <span className="rw-chip" key={id}>
        {onJump && item ? <button onClick={() => onJump(id)}>{name}</button> : <span>{name}</span>}
        <button onClick={() => onChange(ids.filter(x => x !== id))}
          aria-label={t("runbook.ui.remove", { label: name })}>×</button>
      </span>;
    })}
    {available.length > 0 && <Dropdown className="rb-ref-add" value="" icon={<Glyph name="plus" />}
      ariaLabel={t("runbook.ui.add", { label })}
      options={available.map(o => ({ value: o.id, label: o.label, description: o.id }))}
      onChange={id => onChange([...ids, id])} />}
  </div>;
}
