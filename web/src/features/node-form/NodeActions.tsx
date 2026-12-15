// Phase 3B (revised) — context menu (right-click on node or pane) and
// confirm dialog. The menu floats at the cursor on desktop right-click
// and centers on mobile (kebab tap). Each item gets an icon for
// scannability.
// @ts-nocheck — same scope as App.

import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

export interface ActionMenuItem {
  key: string;
  label: string;
  icon?: ReactNode;
  hint?: string;       // small monospace hint right-aligned
  danger?: boolean;
  disabled?: boolean;  // dimmed + non-interactive (e.g. duplicate already exists)
  divider?: boolean;   // pseudo-item: render a divider above this one
  onClick: () => void;
}

interface ActionMenuProps {
  open: boolean;
  position?: { x: number; y: number } | null;
  onClose: () => void;
  items: ActionMenuItem[];
  title?: string;
}

export function ActionMenu({ open, position, onClose, items, title }: ActionMenuProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    // Defer the listener registration to the next frame so the same
    // mousedown that opened the menu doesn't immediately close it.
    const id = requestAnimationFrame(() => document.addEventListener("mousedown", onDocDown));
    window.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(id);
      document.removeEventListener("mousedown", onDocDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  // Translated labels, dividers and touch targets all change the menu size.
  useLayoutEffect(() => {
    const menu = ref.current;
    if (!open || !menu || !position) return;
    const place = () => {
      const pad = parseFloat(getComputedStyle(menu).getPropertyValue("--popup-gutter")) || 8;
      const { clientWidth, clientHeight } = document.documentElement;
      menu.style.left = Math.max(pad, Math.min(position.x, clientWidth - menu.offsetWidth - pad)) + "px";
      menu.style.top = Math.max(pad, Math.min(position.y, clientHeight - menu.offsetHeight - pad)) + "px";
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(menu);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
      menu.style.removeProperty("left");
      menu.style.removeProperty("top");
    };
  }, [open, position]);

  if (!open) return null;

  return (
    <>
      <div className={`action-backdrop ${position ? "action-backdrop--popover" : ""}`} onClick={onClose} />
      <div
        ref={ref}
        className={`action-menu ${position ? "action-menu--popover" : "action-menu--center"}`}
        role="menu"
      >
        {title && <div className="action-menu-title">{title}</div>}
        {items.map((it) => (
          <div key={it.key}>
            {it.divider && <div className="action-menu-divider" />}
            <button
              className={`action-menu-item ${it.danger ? "action-menu-item--danger" : ""} ${it.disabled ? "action-menu-item--disabled" : ""}`}
              onClick={() => { if (!it.disabled) it.onClick(); }}
              disabled={it.disabled}
              role="menuitem"
            >
              {it.icon && <span className="action-menu-icon">{it.icon}</span>}
              <span className="action-menu-label">{it.label}</span>
              {it.hint && <span className="action-menu-hint">{it.hint}</span>}
            </button>
          </div>
        ))}
      </div>
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: string;
  children?: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export function ConfirmDialog({
  open, title, message, children, confirmLabel, danger, onCancel, onConfirm,
}: ConfirmDialogProps) {
  const { t } = useTranslation();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onCancel]);

  if (!open) return null;

  return (
    <div className="confirm-overlay" onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div className="confirm-card" role="dialog" aria-label={title}>
        <div className="confirm-title">{title}</div>
        <div className="confirm-message">{message}</div>
        {children}
        <div className="confirm-actions">
          <button className="nf-btn" onClick={onCancel} autoFocus={danger}>{t("action.cancel")}</button>
          <button className={`nf-btn ${danger ? "nf-btn--danger" : "nf-btn--primary"}`} onClick={onConfirm} autoFocus={!danger}>
            {confirmLabel ?? t("action.save")}
          </button>
        </div>
      </div>
    </div>
  );
}
