import { useTranslation } from "react-i18next";
import { useNodes, useReactFlow, useStore, useViewport } from "@xyflow/react";

const sides = { left: "←", right: "→", top: "↑", bottom: "↓" } as const;
type Side = keyof typeof sides;

// Counts the cards beyond each edge of a small screen. A tap brings the
// nearest one to the centre, so it never lands on an empty part of the map.
export function OffscreenNodes() {
  const { t } = useTranslation();
  const rf = useReactFlow();
  const nodes = useNodes();
  const { x, y, zoom } = useViewport();
  const width = useStore(state => state.width);
  const height = useStore(state => state.height);
  if (!width || !height) return null;
  const found: Partial<Record<Side, { count: number; near: number; x: number; y: number }>> = {};
  for (const node of nodes) {
    const cx = node.position.x + (node.width ?? 0) / 2;
    const cy = node.position.y + (node.height ?? 0) / 2;
    const px = cx * zoom + x, py = cy * zoom + y;
    const beyond = (at: number, size: number) => at < 0 ? at / size : at > size ? (at - size) / size : 0;
    const dx = beyond(px, width), dy = beyond(py, height);
    if (!dx && !dy) continue;
    // A card past a corner belongs to the edge it is further beyond.
    const side: Side = Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? "left" : "right") : dy < 0 ? "top" : "bottom";
    const near = Math.hypot(px - width / 2, py - height / 2);
    const entry = found[side];
    if (!entry) found[side] = { count: 1, near, x: cx, y: cy };
    else {
      entry.count++;
      if (near < entry.near) Object.assign(entry, { near, x: cx, y: cy });
    }
  }
  return <>{(Object.keys(sides) as Side[]).map(side => {
    const entry = found[side];
    return entry && <button key={side} type="button" className="map-edge nopan" data-side={side}
      aria-label={t("topology.beyond." + side, { count: entry.count })}
      onClick={() => void rf.setCenter(entry.x, entry.y, { zoom, duration: 180 })}>
      {side === "right" ? <>{entry.count} <span aria-hidden="true">{sides[side]}</span></>
        : <><span aria-hidden="true">{sides[side]}</span> {entry.count}</>}
    </button>;
  })}</>;
}
