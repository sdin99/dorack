import { createContext, useContext, useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";
import { useBlocker } from "react-router-dom";

type Handler = () => void;
const ActiveLayer = createContext<RefObject<Handler | null> | null>(null);

// Register before a dialog opens. useBlocker needs an effect and a second
// render to register, which otherwise lets a quick Back escape to the list.
function RouteBlocker({ layer }: { layer: RefObject<Handler | null> }) {
  const blocker = useBlocker(({ historyAction }) => historyAction === "POP" && !!layer.current);
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    blocker.reset();
    layer.current?.();
  }, [blocker, layer]);
  return null;
}

export function BackScope({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const layer = useRef<Handler | null>(null);
  return <ActiveLayer.Provider value={layer}>
    {enabled && <RouteBlocker layer={layer} />}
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
