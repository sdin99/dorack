import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { INFRA_META, SOFTWARE } from "@/features/lab/node-detail-schema";
import { history, type Direction } from "@/lib/history";
import { customId, customOf } from "../../../../api/src/lib/custom-software";

type Props = {
  direction: Direction;
  enabled?: boolean;
  perform?: () => void;
  children: ReactNode;
  nodes: Record<string, { name: string; meta?: Record<string, unknown> }>;
};

export function HistoryButton({ direction, enabled, perform, children, nodes }: Props) {
  const { t } = useTranslation();
  const preview = history.preview(direction);
  const [visible, setVisible] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const held = useRef(false);
  const undo = direction === "undo";
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  const shortcut = mac ? (undo ? "⌘Z" : "⌘⇧Z") : (undo ? "Ctrl+Z" : "Ctrl+Shift+Z");
  const label = t("action." + direction);
  const { targets = [], software = [], destination, checksOff, kind } = preview ?? {};
  const target = targets.length === 1 || ["link", "unlink", "connection"].includes(kind ?? "")
    ? targets.map(id => nodes[id]?.name ?? id).join(" → ")
    : t("history.nodes", { count: targets.length });
  const details = [
    kind && t("history." + kind),
    destination ? target + " → " + t("infraChange.names." + destination, {
      defaultValue: INFRA_META[destination]?.name ?? destination,
    }) : target,
    software.map(id => customId(id)
      ? targets.map(key => customOf(nodes[key]?.meta, id)?.name).find(Boolean) ?? t("sw.custom")
      : SOFTWARE[id]?.name ?? id).join(", "),
    checksOff && t("history.off"),
  ].filter(Boolean).join(" · ");
  const hide = () => { window.clearTimeout(timer.current); setVisible(false); };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => { if (!enabled) hide(); }, [enabled]);

  return <button type="button" className="react-flow__controls-button dorack-ctrl-stroke history-button"
    disabled={!enabled} data-testid={"map-" + direction} aria-label={label}
    aria-description={preview ? details + " (" + shortcut + ")" : undefined}
    onPointerEnter={e => { if (e.pointerType === "mouse") setVisible(true); }}
    onPointerLeave={hide} onBlur={hide} onPointerCancel={hide}
    onFocus={e => { if (e.currentTarget.matches(":focus-visible")) setVisible(true); }}
    onKeyDown={e => { if (e.key === "Escape") hide(); }}
    onPointerDown={e => {
      held.current = false;
      if (e.pointerType !== "touch") return;
      timer.current = window.setTimeout(() => { held.current = true; setVisible(true); }, 450);
    }}
    onPointerUp={hide} onContextMenu={e => e.preventDefault()}
    onClick={e => {
      hide();
      if (!held.current || e.detail === 0) perform?.();
      held.current = false;
    }}>
    {children}
    {enabled && visible && preview && <span className="history-tip" role="tooltip">
      <strong>{label}<kbd>{shortcut}</kbd></strong>{details}
    </span>}
  </button>;
}
