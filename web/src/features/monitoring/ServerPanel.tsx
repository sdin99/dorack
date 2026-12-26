import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { NodeIcon } from "@/components/icons/NodeIcon";
import { fetchServerHour } from "@/lib/data-source/api";
import { useDorack } from "@/lib/data-source/DorackData";
import { isAgentProbe } from "../../../../api/src/agents/policy";
import { Disks } from "./Disks";
import { mbps, sumOf, type Server } from "./live";
import { amount, isHigh, memoryOf, Note, percent, rate, Sign, Spark } from "./parts";
import { useSilence } from "./ServerTable";

const LINKED = 4;

export function ServerPanel({ server, paused, onClose, onTopology, onRunbook, onHistory }: {
  server: Server; paused: boolean; onClose: () => void; onTopology: (id: string) => void; onRunbook: (id: string) => void; onHistory: () => void;
}) {
  const { t } = useTranslation(), { NODES, EDGES, RUNBOOKS } = useDorack(), silence = useSilence();
  const title = useRef<HTMLHeadingElement>(null);
  // Chosen in the list that stood here: what had the focus is gone.
  useLayoutEffect(() => { if (document.activeElement === document.body) title.current?.focus({ preventScroll: true }); }, []);
  const { uid, id, node, live, state } = server, agent = isAgentProbe(node.meta.probe);
  const { data, isError, refetch } = useQuery({ queryKey: ["monitoring", "server", uid], queryFn: () => fetchServerHour(uid), refetchInterval: paused ? false : 15_000 });
  const lines = data?.lines ?? {}, io = sumOf(lines.netIn, lines.netOut), now = state === "silent" ? undefined : live;
  const linked = [...new Set([node.parentId, ...EDGES.filter(edge => edge.type !== "contains").map(edge => edge.sourceId === id ? edge.targetId : edge.targetId === id ? edge.sourceId : null)])]
    .flatMap(other => other && other !== id && NODES[other] ? [NODES[other].name as string] : []);
  const runbooks = ((NODES[id]?.runbooks ?? []) as string[]).flatMap(book => RUNBOOKS[book] ? [RUNBOOKS[book]] : []);
  const chart = (key: string, name: string, value: ReactNode, detail: ReactNode, values?: (number | null)[], high = false, max?: number) =>
    <div key={key} className="mon-big" data-high={high || undefined}><div><b>{name}</b><span>{detail}</span><strong>{value}</strong></div><Spark values={values} height={40} max={max} /></div>;
  const share = (key: string, name: string, value?: number | null, total?: number | null) => chart(key, name, percent(value), amount(value, total), lines[key], key !== "gpu" && isHigh(value));
  return <>
    <header className="mon-panel-head">
      <NodeIcon node={node} size={24} />
      <h2 ref={title} tabIndex={-1}>{server.name}</h2>
      <button type="button" className="mon-icon" aria-label={t("action.close")} title={t("action.close")} onClick={onClose}><Sign name="close" /></button>
    </header>
    {state !== "ok" && <p className="mon-panel-state" data-state={state}>{silence(server)}</p>}
    {server.tags.length > 0 && <p className="mon-quiet">{server.tags.map(tag => "#" + tag).join(" ")}</p>}
    {linked.length > 0 && <p className="mon-quiet">{t("monitoring.linked", { names: linked.slice(0, LINKED).join(", ") + (linked.length > LINKED ? " +" + (linked.length - LINKED) : "") })}</p>}
    {isError && !data && <Note alert>{t("usage.failed")} <button type="button" className="mon-link" onClick={() => void refetch()}>{t("usage.retry")}</button></Note>}
    <div className="mon-charts" aria-busy={!data && !isError}>
      {share("cpu", "CPU", now?.cpu)}
      {share("mem", t("usage.names.mem"), now?.mem, now?.memTotal)}
      {now && data?.disks.length ? <Disks key={uid} disks={data.disks} older={data.olderAgent} /> : share("disk", t("usage.names.disk"), now?.disk, now?.diskTotal)}
      {live?.gpus?.flatMap((gpu, i, { length }) => {
        const place = i ? String(i + 1) : "", name = length > 1 ? " " + (i + 1) : "", mine = now?.gpus?.[i];
        return [gpu.busy !== null && share("gpu" + place, "GPU" + name, mine?.busy), gpu.mem !== null && share("vram" + place, "VRAM" + name, mine?.mem, mine?.memTotal)];
      })}
      {(agent || io.some(value => value !== null)) && chart("net", t("monitoring.network"), <>{rate(mbps(now?.netIn, now?.netOut))} <small>Mbps</small></>,
        now && now.netIn !== null && t("monitoring.inOut", { in: rate(mbps(now.netIn)), out: rate(mbps(now.netOut)) }), io, false, Math.max(10, ...io.map(value => value ?? 0)) * 1.1)}
      <p className="mon-quiet mon-span">{t("monitoring.lastHour")}</p>
    </div>
    {!agent && <Note>{t("monitoring.exporter")}</Note>}
    {agent && data && state !== "silent" && (data.processes?.length ? <table className="mon-processes">
      <thead><tr><th scope="col">{t("monitoring.process")}</th><th scope="col">CPU</th><th scope="col">{t("usage.names.mem")}</th></tr></thead>
      <tbody>{data.processes.map(({ name, count, cpu, memory }, i) => <tr key={name + i}>
        <td>{name}{count > 1 && <small> ×{count}</small>}</td><td>{cpu < 10 ? Math.round(cpu * 10) / 10 : Math.round(cpu)}%</td><td>{memoryOf(memory)}</td></tr>)}</tbody>
    </table> : data.allowed === "off" ? <Note>{t("monitoring.processesOff")}</Note> : data.allowed === "hidden" ? <Note>{t("agent.processes.hidden")}</Note> : null)}
    {runbooks.length > 0 && <section className="mon-books"><h3>{t("runbook.title")}</h3>
      {runbooks.slice(0, 5).map(book => <button type="button" key={book.id} onClick={() => onRunbook(book.id)}><Sign name="book" /><span>{book.title}</span></button>)}</section>}
    <div className="mon-acts"><button type="button" className="mon-btn" onClick={onHistory}><Sign name="history" />{t("monitoring.tabs.history")}</button><button type="button" className="mon-btn" onClick={() => onTopology(id)}><Sign name="map" />{t("monitoring.showOnMap")}</button></div>
  </>;
}

/** Where there is no room beside the table. */
export function Sheet({ label, wide, onClose, children }: { label: string; wide?: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null), outside = useRef(false);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    // Its name first, not the button that closes it.
    dialog.querySelector("h2")?.focus({ preventScroll: true });
    return () => dialog.close();
  }, []);
  return <dialog className="mon-sheet" data-wide={wide || undefined} ref={ref} aria-label={label} onCancel={e => { e.preventDefault(); if (e.target === e.currentTarget) onClose(); }}
    onPointerDown={e => { outside.current = e.target === e.currentTarget; }}
    onClick={e => { if (outside.current && e.target === e.currentTarget) onClose(); outside.current = false; }}>
    <div className="mon-panel">{children}</div>
  </dialog>;
}
