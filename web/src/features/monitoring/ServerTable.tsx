import { useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { NodeIcon } from "@/components/icons/NodeIcon";
import type { Lines } from "@/lib/data-source/api";
import { byValue, heldOrder, mbps, METRICS, sumOf, type Metric, type Server } from "./live";
import { busiest, isHigh, Level, percent, rate, Spark, useWhen } from "./parts";

export type Order = Metric | "map";

/** What stands in place of the values of a server that has none. */
export function useSilence() {
  const { t } = useTranslation(), { moment } = useWhen();
  return ({ state, silent }: Server) => silent && state !== "maintenance"
    ? t("monitoring.lastSignal", { what: t("monitoring.what." + (silent.cause === "host" ? "stopped" : silent.cause === "agent" ? "quit" : "lost")), time: moment(silent.since) })
    : t(state === "maintenance" ? "status.maintenance" : "monitoring.waiting");
}

// Rows must not run away from the pointer, or from whoever reads them with the keyboard.
function useHeldRows(servers: Server[], order: Order) {
  const table = useRef<HTMLDivElement>(null), [over, setOver] = useState(false), last = useRef<{ order: Order; uids: string[] }>({ order, uids: [] });
  const held = last.current.order === order && last.current.uids.length > 0 && (over || !!table.current?.querySelector(":focus-visible"));
  const rows = order === "map" ? servers : held ? heldOrder(servers, last.current.uids) : byValue(servers, order);
  last.current = { order, uids: rows.map(server => server.uid) };
  return { rows, hold: { ref: table, onPointerEnter: (e: React.PointerEvent) => setOver(e.pointerType === "mouse"), onPointerLeave: () => setOver(false) } };
}

export function ServerTable({ servers, order, onOrder, lines, selected, onSelect, tags }: {
  servers: Server[]; order: Order; onOrder?: (order: Metric) => void; lines?: Record<string, Lines>; selected?: string; onSelect: (id: string) => void; tags?: boolean;
}) {
  const { t } = useTranslation(), silence = useSilence(), { rows, hold } = useHeldRows(servers, order);
  const gpu = servers.some(server => server.live?.gpus?.length), names = { cpu: "CPU", mem: t("usage.names.mem"), disk: t("usage.names.disk") };
  const network = t("monitoring.network"), columns = 5 + Number(gpu) + Number(!!tags);
  const cell = (label: string, value: ReactNode, chart: ReactNode, high = false, extra = false) =>
    <div role="cell" key={label} className="mon-cell" data-label={label} data-high={high || undefined} data-extra={extra || undefined}><b>{value}</b>{chart}</div>;
  return <div className="mon-table" role="table" aria-label={t("monitoring.servers", { count: servers.length })} data-dense={!lines || undefined}
    style={{ "--cols": columns - 1 } as React.CSSProperties} {...hold}>
    <div role="rowgroup" className="mon-heads"><div role="row" className="mon-row mon-row--head">
      <span role="columnheader">{t("monitoring.server")}</span>
      {METRICS.map(metric => onOrder ? <span key={metric} role="columnheader" aria-sort={order === metric ? "descending" : "none"}>
        <button type="button" onClick={() => onOrder(metric)}>{names[metric]}<i aria-hidden="true" /></button></span>
        : <span key={metric} role="columnheader">{names[metric]}</span>)}
      <span role="columnheader">{network} <small>Mbps</small></span>
      {gpu && <span role="columnheader">GPU</span>}
      {tags && <span role="columnheader">{t("search.tags")}</span>}
    </div></div>
    <div role="rowgroup">{rows.map(server => {
      const { live, id, uid, state } = server, line = lines?.[uid], io = sumOf(line?.netIn, line?.netOut), off = !live || state === "silent";
      return <div role="row" key={uid} className="mon-row" data-state={state} data-selected={selected === id || undefined}>
        <div role="cell" className="mon-who" style={{ "--in": order === "map" ? Math.min(server.depth, 3) : 0 } as React.CSSProperties}>
          <NodeIcon node={server.node} size={tags ? 18 : 22} />
          <button type="button" data-server={id} aria-pressed={selected === id} onClick={() => onSelect(id)}>{server.name}</button>
          {state === "maintenance" && live && <small>{t("status.maintenance")}</small>}
          <i className="mon-dot" data-tone={state} aria-hidden="true" />
        </div>
        {off ? <div role="cell" className="mon-off" aria-colspan={columns - 1}>{silence(server)}</div> : <>
          {METRICS.map(metric => cell(names[metric], percent(live[metric]), metric === "disk" || !lines ? <Level value={live[metric]} /> : <Spark values={line?.[metric]} />, isHigh(live[metric])))}
          {cell(network, rate(mbps(live.netIn, live.netOut)), lines && live.netIn !== null && <Spark values={io} max={Math.max(10, ...io.map(value => value ?? 0)) * 1.1} />, false, true)}
          {gpu && cell("GPU", live.gpus ? percent(busiest(live)) : "", live.gpus && lines && <Spark values={line?.gpu} />, false, true)}
          {tags && <div role="cell" className="mon-tags">{server.tags.map(tag => "#" + tag).join(" ")}</div>}
        </>}
      </div>;
    })}</div>
  </div>;
}
