import { createContext, useEffect, useRef, useState, type RefObject } from "react";
import { useBlocker } from "react-router-dom";
import { useTranslation } from "react-i18next";

type Guard = (leave: () => void) => void;
export const GuardSettings = createContext<Guard>(leave => leave());

export function dismissChild(child: HTMLDialogElement) {
  // Respect the same cancel handlers (including in-flight mutations) on Back and Esc.
  if (child.dispatchEvent(new Event("cancel", { cancelable: true }))) child.close();
}

// Only read the state marker. Credentials and form values stay in their owner.
function reason(root: HTMLDialogElement | null) {
  if (root?.querySelector("[data-leave=busy]")) return "busy";
  if (root?.querySelector("[data-leave=secret]")) return "secret";
  if (root?.querySelector("[data-leave=draft], .git-modal-overlay")) return "draft";
}

export function useSettingsGuard(root: RefObject<HTMLDialogElement | null>) {
  const { t } = useTranslation();
  const prompt = useRef<HTMLDialogElement>(null);
  const [local, setLocal] = useState<(() => void) | null>(null);
  const blocker = useBlocker(() => !!reason(root.current) || !!root.current?.querySelector("dialog[open]"));
  const blocked = blocker.state === "blocked";
  const show = blocked || !!local;

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!reason(root.current)) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [root]);

  useEffect(() => {
    if (!show) return;
    const child = root.current?.querySelector<HTMLDialogElement>("dialog[open]");
    if (blocked && child && child !== prompt.current) {
      // Back dismisses the nested confirmation first, respecting its busy guard.
      blocker.reset();
      dismissChild(child);
      return;
    }
    prompt.current?.showModal();
  }, [show, blocked, blocker, root]);

  const guard: Guard = leave => {
    if (reason(root.current)) setLocal(() => leave);
    else leave();
  };
  const message = reason(root.current) ?? "draft";
  const finish = (accept: boolean) => {
    prompt.current?.close();
    setLocal(null);
    if (blocked) {
      if (accept) blocker.proceed();
      else blocker.reset();
    } else if (accept) local?.();
  };
  const confirmation = <dialog ref={prompt} className="settings-discard sk-dialog"
    aria-labelledby="settings-discard-title" onCancel={e => { e.preventDefault(); finish(false); }}>
    <h2 id="settings-discard-title">{t("settings.window." + message)}</h2>
    {message === "secret" && <p>{t("restricted.once")}</p>}
    <div className="settings-subcard-actions">
      <button className="settings-btn" onClick={() => finish(false)}>
        {t(message === "busy" ? "action.close" : "action.cancel")}
      </button>
      {message !== "busy" && <button className="settings-btn settings-btn--primary"
        data-testid="settings-discard" onClick={() => finish(true)}>
        {t(message === "secret" ? "settings.window.saved" : "settings.window.discard")}
      </button>}
    </div>
  </dialog>;
  return { guard, confirmation };
}
