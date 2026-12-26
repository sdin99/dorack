import { useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { valueOf, type Attention, type Group, type Metric, type Server } from "./live";
import { percent } from "./parts";
import { useSilence } from "./ServerTable";

const heat = (value: number) => `color-mix(in oklab, var(--accent) ${Math.round(4 + (value / 100) ** 1.2 * 62)}%, var(--surface-1))`;

/** Many servers at once: how busy each is, in groups. */
export function Tiles({ groups, by, metric, attention, selected, onSelect }: {
  groups: Group[]; by: "host" | "tag"; metric: Metric; attention: Attention[]; selected?: string; onSelect: (id: string) => void;
}) {
  const { t } = useTranslation(), silence = useSilence(), [tip, setTip] = useState<{ server: Server; left: number; top: number; below: boolean } | null>(null);
  const tones = new Map([...attention].reverse().map(item => [item.nodeId, item.tone])), names = { cpu: "CPU", mem: t("usage.names.mem"), disk: t("usage.names.disk") };
  function point(target: Element, server: Server) {
    const box = target.getBoundingClientRect(), below = box.top < 170;
    setTip({ server, below, left: Math.max(8, Math.min(innerWidth - 268, box.left)), top: below ? box.bottom + 6 : box.top - 6 });
  }
  const tile = (server: Server, wide = false) => {
    const { id, uid, name, state } = server, value = state === "silent" ? null : valueOf(server, metric);
    return <button type="button" key={uid} className={wide ? "mon-host" : "mon-tile"} data-server={id} data-state={state} data-tone={tones.get(id)} data-value={percent(value)}
      aria-pressed={selected === id} aria-label={`${name}, ${value === null ? silence(server) : names[metric] + " " + percent(value)}`} onClick={() => onSelect(id)}
      style={!wide && value !== null ? { background: heat(value) } : undefined}
      onPointerEnter={e => { if (e.pointerType === "mouse") point(e.currentTarget, server); }} onPointerLeave={() => setTip(null)}
      onFocus={e => { if (e.currentTarget.matches(":focus-visible")) point(e.currentTarget, server); }} onBlur={() => setTip(null)}>
      <span>{name}</span>{wide && <b>{value === null ? silence(server).split(" · ")[0] : (state === "maintenance" ? t("status.maintenance") + " " : "") + percent(value)}</b>}
    </button>;
  };
  return <div className="mon-groups" data-by={by}>
    {groups.map(({ key, name, host, items, rest, wide }) => <section key={key} className="mon-group" data-rest={rest || undefined} data-wide={wide || undefined}>
      {host ? tile(host, true) : <h4>{rest ? t(by === "tag" ? "monitoring.noTag" : "monitoring.otherHosts") : name}<span>{items.length}</span></h4>}
      <div>{items.map(server => tile(server))}</div>
    </section>)}
    {tip && createPortal(<div className="mon-tip" aria-hidden="true" data-below={tip.below || undefined} style={{ left: tip.left, top: tip.top }}>
      <b>{tip.server.name}</b>{tip.server.tags.length > 0 && <span>{tip.server.tags.map(tag => "#" + tag).join(" ")}</span>}
      <p>{tip.server.live && tip.server.state !== "silent" ? (["cpu", "mem", "disk"] as const).map(one => names[one] + " " + percent(tip.server.live![one]) + (one === "disk" && tip.server.live!.diskName ? ` (${tip.server.live!.diskName})` : "")).join(" · ") : silence(tip.server)}</p>
    </div>, document.body)}
  </div>;
}
