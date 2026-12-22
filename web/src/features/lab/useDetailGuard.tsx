import { useEffect, useLayoutEffect, useState, type RefObject } from "react";
import { createPortal, flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { ConfirmDialog } from "@/features/node-form/NodeActions";

type Action = () => void;
export type DetailGuard = RefObject<{
  leave: (next: Action) => void;
  back: Action;
} | null>;

// The detail pane stays mounted beside the map. Keep the pending destination
// here so cancelling an exit never changes the selection, URL or active tab.
export function useDetailGuard(ref: DetailGuard, options: {
  title: string; active?: boolean; dirty: boolean; busy?: boolean;
  close: Action; stepBack?: Action; restoreFocus?: Action;
}) {
  const { title, active = true, dirty, busy, close, stepBack, restoreFocus } = options;
  const { t } = useTranslation();
  const [pending, setPending] = useState<Action | null>(null);
  const stay = () => {
    setPending(null);
    if (restoreFocus) requestAnimationFrame(restoreFocus);
  };
  const leave = (next: Action) => {
    if (busy || pending) return;
    const proceed = () => { close(); next(); };
    if (dirty) setPending(() => proceed);
    else proceed();
  };
  const back = () => {
    if (busy) return;
    if (pending) stay();
    else if (stepBack) stepBack();
    else leave(() => {});
  };
  useLayoutEffect(() => {
    if (!active) return;
    const guard = { leave, back };
    ref.current = guard;
    return () => { if (ref.current === guard) ref.current = null; };
  });
  useEffect(() => {
    if (!active || (!dirty && !busy)) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [active, dirty, busy]);

  const confirmation = pending && createPortal(
    <ConfirmDialog open danger title={title} message={t("settings.window.draft")}
      confirmLabel={t("settings.window.discard")} onCancel={stay}
      onConfirm={() => {
        // Navigation and undo check for open dialogs before proceeding.
        flushSync(() => setPending(null));
        pending();
      }} />, document.body);
  return { back, confirmation };
}
