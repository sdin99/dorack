import { createContext, useContext, useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { useBlocker } from "react-router-dom";

type Handler = () => void;
const ActiveLayer = createContext<RefObject<Handler | null> | null>(null);

// Register before a dialog opens. useBlocker needs an effect and a second
// render to register, which otherwise lets a quick Back escape to the list.
type BackHandler = { layer: RefObject<Handler | null>; fallback?: RefObject<{ back: Handler } | null> };
function RouteBlocker({ layer, fallback }: BackHandler) {
  // A modal takes precedence over the active editor under it.
  const blocker = useBlocker(({ historyAction }) => historyAction === "POP" && !!(layer.current || fallback?.current));
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    blocker.reset();
    (layer.current ?? fallback?.current?.back)?.();
  }, [blocker, layer, fallback]);
  return null;
}

export function BackScope({ enabled, fallback, children }: { enabled: boolean; fallback?: BackHandler["fallback"]; children: ReactNode }) {
  const layer = useRef<Handler | null>(null);
  return <ActiveLayer.Provider value={layer}>
    {enabled && <RouteBlocker layer={layer} fallback={fallback} />}
    {children}
  </ActiveLayer.Provider>;
}

// One handler per stack, including any nested confirmation or busy guard.
export function DismissOnBack({ dismiss, unsaved = false }: { dismiss: Handler; unsaved?: boolean }) {
  const layer = useContext(ActiveLayer);
  useLayoutEffect(() => {
    if (!layer) return;
    layer.current = dismiss;
    return () => { if (layer.current === dismiss) layer.current = null; };
  }, [layer, dismiss]);
  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);
  return null;
}
