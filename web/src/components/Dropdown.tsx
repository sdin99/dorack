// Single-select. Focus stays on the trigger while the listbox is portalled
// to body to escape clipped editors and sheets.
import * as React from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export interface DropdownOption {
  value: string;
  label: string;
  disabled?: boolean;
  lang?: string;
  // Optional supporting bits — both layered into the option row so callers
  // can disambiguate same-named items (description) or show a visual
  // shorthand (icon = any ReactNode, e.g. a NodeIcon).
  description?: string;
  icon?: React.ReactNode;
}

export interface DropdownProps {
  value: string;
  onChange: (value: string) => void;
  options: DropdownOption[];
  placeholder?: string;
  disabled?: boolean;
  className?: string; // extra class on the trigger button
  ariaLabel?: string;
  testId?: string;
  icon?: React.ReactNode; // shows only this on the trigger; needs ariaLabel
  // Fires whenever the menu closes (click outside, Esc, or selection).
  // Lets callers wired into an edit-mode (e.g. EditableSpecRow) exit
  // editing when the user dismisses the dropdown without picking.
  onClose?: () => void;
}

type Placement = "below" | "above";
interface MenuPos { top: number; left: number; width: number; maxHeight: number; placement: Placement; }

export function Dropdown({
  value, onChange, options, placeholder, disabled, className, ariaLabel, testId, icon, onClose,
}: DropdownProps) {
  const listId = React.useId();
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState<number>(-1);
  const [pos, setPos] = useState<MenuPos | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const selectedIdx = options.findIndex((o) => o.value === value);
  const selected = selectedIdx >= 0 ? options[selectedIdx] : undefined;

  const reposition = () => {
    if (!triggerRef.current) return;
    const r = triggerRef.current.getBoundingClientRect();
    const css = getComputedStyle(triggerRef.current);
    const gap = parseFloat(css.getPropertyValue("--popup-gap")) || 8;
    const gutter = parseFloat(css.getPropertyValue("--popup-gutter")) || 8;
    const maxWidth = document.documentElement.clientWidth - gutter * 2;
    const width = Math.min(r.width, maxWidth);
    const menu = menuRef.current;
    const menuW = menu?.offsetWidth ?? width;
    // Measure the full content, even if the previous placement clipped the menu.
    const limit = parseFloat(css.getPropertyValue("--popup-limit")) || Infinity;
    const menuH = menu ? Math.min(menu.scrollHeight + menu.offsetHeight - menu.clientHeight, limit) : 0;
    const below = window.innerHeight - r.bottom - gap - gutter;
    const above = r.top - gap - gutter;
    const placement = menuH > below && above > below ? "above" : "below";
    const maxHeight = Math.max(0, placement === "above" ? above : below);
    const left = Math.max(gutter, Math.min(r.left, maxWidth + gutter - menuW));
    const top = placement === "below" ? r.bottom + gap : r.top - gap;
    setPos((prev) => {
      if (prev && prev.top === top && prev.left === left && prev.width === width &&
          prev.placement === placement && prev.maxHeight === maxHeight) return prev;
      return { top, left, width, placement, maxHeight };
    });
  };

  useLayoutEffect(() => { if (open) reposition(); });

  useEffect(() => {
    if (!open) return;
    const onMove = () => reposition();
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true); // capture = all scrollables
    return () => {
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
    };
  }, [open]);

  // Click outside closes.
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node;
      if (triggerRef.current?.contains(t)) return;
      if (menuRef.current?.contains(t)) return;
      setOpen(false);
      onClose?.();
    };
    document.addEventListener("pointerdown", onDoc);
    return () => document.removeEventListener("pointerdown", onDoc);
  }, [open, onClose]);

  const show = (fromEnd = false) => {
    const first = options.findIndex((o) => !o.disabled);
    const last = options.map((o) => !o.disabled).lastIndexOf(true);
    setHighlight(selected && !selected.disabled ? selectedIdx : fromEnd ? last : first);
    setOpen(true);
  };

  useLayoutEffect(() => {
    const menu = menuRef.current;
    const row = menu?.children[highlight] as HTMLElement | undefined;
    if (!open || !menu || !row) return;
    const inset = parseFloat(getComputedStyle(menu).paddingTop);
    const delta = row.offsetTop - menu.scrollTop;
    if (delta < inset) menu.scrollTop = row.offsetTop - inset;
    else if (delta + row.offsetHeight > menu.clientHeight - inset) {
      menu.scrollTop = row.offsetTop + row.offsetHeight - menu.clientHeight + inset;
    }
  }, [open, highlight, pos?.maxHeight]);

  const moveHighlight = (dir: 1 | -1) => {
    setHighlight((h) => {
      let n = h;
      for (let i = 0; i < options.length; i++) {
        n = (n + dir + options.length) % options.length;
        if (!options[n]?.disabled) return n;
      }
      return h;
    });
  };

  const selectAt = (i: number) => {
    if (i < 0 || i >= options.length) return;
    const o = options[i];
    if (o.disabled) return;
    if (o.value !== value) onChange(o.value);
    setOpen(false);
    onClose?.();
    triggerRef.current?.focus();
  };

  const onKey = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (!open) {
      if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        show(e.key === "ArrowUp");
      }
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      // Stop native bubbling so window-level keydown handlers (e.g. sheet
      // Esc-to-close) don't fire when the user is just dismissing the menu.
      e.stopPropagation();
      e.nativeEvent.stopImmediatePropagation();
      setOpen(false);
      onClose?.();
      return;
    }
    if (e.key === "ArrowDown") { e.preventDefault(); moveHighlight(1); return; }
    if (e.key === "ArrowUp")   { e.preventDefault(); moveHighlight(-1); return; }
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); selectAt(highlight); return; }
    if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      setHighlight(e.key === "Home" ? options.findIndex((o) => !o.disabled)
        : options.map((o) => !o.disabled).lastIndexOf(true));
    }
    if (e.key === "Tab") { setOpen(false); onClose?.(); }
  };

  const triggerLabel = selected?.label ?? placeholder ?? "";

  const menu = open && pos ? createPortal(
    <div
      ref={menuRef}
      id={listId}
      role="listbox"
      aria-label={ariaLabel}
      className={`sd-dropdown-menu sd-dropdown-menu--${pos.placement}`}
      style={{
        position: "fixed",
        top: pos.placement === "below" ? pos.top : undefined,
        bottom: pos.placement === "above" ? window.innerHeight - pos.top : undefined,
        left: pos.left,
        minWidth: pos.width,
        maxHeight: `min(var(--popup-limit), ${pos.maxHeight}px)`,
      }}
    >
      {options.map((o, i) => (
        <button
          key={o.value}
          id={`${listId}-${i}`}
          lang={o.lang}
          type="button"
          role="option"
          aria-selected={o.value === value}
          disabled={o.disabled}
          tabIndex={-1}
          className={
            "sd-dropdown-opt" +
            (i === highlight ? " sd-dropdown-opt--active" : "") +
            (o.value === value ? " sd-dropdown-opt--selected" : "")
          }
          onMouseMove={() => !o.disabled && setHighlight(i)}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => selectAt(i)}
        >
          {o.icon && <span className="sd-dropdown-opt-icon" aria-hidden="true">{o.icon}</span>}
          <span className="sd-dropdown-opt-text">
            <span className="sd-dropdown-opt-lbl">{o.label}</span>
            {o.description && <span className="sd-dropdown-opt-desc">{o.description}</span>}
          </span>
          {o.value === value && (
            <svg className="sd-dropdown-check" width="16" height="16" viewBox="0 0 16 16"
              fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
              <path d="M2.5 8l3.5 3.5L13.5 4" />
            </svg>
          )}
        </button>
      ))}
    </div>,
    // A native modal makes every element outside its subtree inert.
    triggerRef.current?.closest("dialog[open]") ?? document.body,
  ) : null;

  return (
    <>
      <button
        ref={triggerRef}
        role="combobox"
        data-testid={testId}
        aria-controls={open && pos ? listId : undefined}
        aria-activedescendant={open && pos && options[highlight] ? `${listId}-${highlight}` : undefined}
        type="button"
        className={`sd-dropdown${open ? " sd-dropdown--open" : ""}${className ? " " + className : ""}`}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={() => {
          if (!open) show();
          else { setOpen(false); onClose?.(); }
        }}
        onKeyDown={onKey}
      >
        {icon ?? <>
          {selected?.icon && <span className="sd-dropdown-trigger-icon" aria-hidden="true">{selected.icon}</span>}
          <span className="sd-dropdown-label" lang={selected?.lang}>{triggerLabel}</span>
          <svg
            className="sd-dropdown-caret"
            width="14" height="14" viewBox="0 0 22 22"
            fill="none" stroke="currentColor" strokeWidth="1.8"
            strokeLinecap="round" strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M5 8l6 6 6-6" />
          </svg>
        </>}
      </button>
      {menu}
    </>
  );
}
