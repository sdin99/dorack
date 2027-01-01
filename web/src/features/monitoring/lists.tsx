import { useState, type ReactNode } from "react";
import { gap } from "@/i18n/units";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { NodeIcon } from "@/components/icons/NodeIcon";
import { checkMessage } from "@/lib/check-message";
import { fetchEvents, type Job } from "@/lib/data-source/api";
import { useDorack } from "@/lib/data-source/DorackData";
import { useJobText } from "@/features/jobs/text";
import { checkInfo } from "@/features/lab/Monitoring";
import { checkName, program } from "@/features/lab/node-detail-schema";
import { checksOf, type Attention, type LabNode, type Nodes, type Server } from "./live";
import { useEventText } from "./event-text";
import { useSizes, useWhen } from "./parts";

const NAMED = 3, ROWS = 8, CHECKS = 40, EVENTS = 5;

function Items({ items, limit }: { items: { key: string; tone?: "err" | "warn"; name: string; what: ReactNode; when: string; note?: ReactNode; pick?: () => void }[]; limit?: number }) {
  const { t } = useTranslation(), [all, setAll] = useState(false), shown = all || !limit ? items : items.slice(0, limit);
  return <><ul className="mon-items">{shown.map(({ key, tone, name, what, when, note, pick }) => <li key={key} data-tone={tone}>
    <button type="button" disabled={!pick} onClick={pick}><b>{name}</b><em>{what}</em><time>{when}</time>{note ? <span>{note}</span> : null}</button></li>)}</ul>
    {shown.length < items.length && <button type="button" className="mon-link" onClick={() => setAll(true)}>{t("monitoring.more", { count: items.length - shown.length })}</button>}</>;
}

export function AttentionList({ items, servers, onPick, onJob }: { items: Attention[]; servers: Server[]; onPick: (nodeId: string) => void; onJob: (job: Job) => void }) {
  const { t, i18n } = useTranslation(), { NODES } = useDorack(), { date, lasted, since } = useWhen(), { size } = useSizes(), { trouble } = useJobText();
  const machines = new Map(servers.map(server => [server.id, server]));
  const nameOf = ({ nodeId, checkKey }: { nodeId: string; checkKey: string }) =>
    [NODES[nodeId]?.name ?? nodeId, checkKey !== "infra" && (program(NODES[nodeId], checkKey)?.name ?? checkKey)].filter(Boolean).join(" ");
  function also(others: Attention["others"]) {
    if (!others.length) return "";
    const hosts = others.filter(one => one.checkKey === "infra" && machines.has(one.nodeId)).length, services = others.length - hosts;
    return t("monitoring.also", { names: others.length <= NAMED ? others.map(nameOf).join(", ")
      : [hosts > 0 && t("monitoring.servers", { count: hosts }), services > 0 && t("monitoring.services", { count: services })].filter(Boolean).join(", ") });
  }
  function why({ what, since: from, disks, message, job }: Attention) {
    if (job) return trouble(job);
    if (what === "lost") return t("monitoring.why.lost", { time: lasted(Date.now() - from!) });
    if (what === "failed") return checkMessage(t, message);
    if (!disks) return t("monitoring.why." + what);
    if (disks.length === 1) return [disks[0].fullAt && t("monitoring.why.full", { date: date(disks[0].fullAt) }), disks[0].left != null && t("monitoring.why.left", { size: size(disks[0].left) })].filter(Boolean).join(gap(i18n.language));
    // The first one stands above. In short, so that all of them fit.
    return disks.map(({ name, value, left, fullAt }, i) => [i > 0 && `${name ?? t("monitoring.disks.system")} ${Math.round(value)}%`, left != null && t("monitoring.disks.free", { size: size(left) }), fullAt && t("monitoring.disks.full", { date: date(fullAt) })].filter(Boolean).join(", ")).join(" · ");
  }
  return <section className="mon-attention" data-testid="attention">
    <h3>{t("monitoring.attention")}{items.length > 0 && <span>{items.length}</span>}</h3>
    {!items.length ? <p className="mon-quiet">{t("monitoring.nothing")}</p> : <Items limit={ROWS} items={items.map(item => ({ key: item.key, tone: item.tone, name: item.name,
      what: item.job ? t(`monitoring.what.${item.what}Of`, { job: item.job.name }) : item.checkKey ? t("monitoring.what.failedApp", { program: program(NODES[item.nodeId], item.checkKey)?.name ?? item.checkKey }) : [t("monitoring.what." + item.what, { value: Math.round(item.value ?? 0) }), item.disks?.[0].name].filter(Boolean).join(" · "),
      when: item.since === null ? "" : since(item.since), note: [why(item), also(item.others)].filter(Boolean).join(" · "), pick: () => item.job ? onJob(item.job) : onPick(item.nodeId) }))} />}
  </section>;
}

export function EventList({ paused, onEvent, onAll }: { paused: boolean; onEvent: (id: string) => void; onAll: () => void }) {
  const { t } = useTranslation(), { moment } = useWhen(), text = useEventText();
  const { data } = useQuery({ queryKey: ["monitoring", "events"], queryFn: () => fetchEvents(30), refetchInterval: paused ? false : 15_000 });
  // What is still going on stands above.
  const events = data?.events.filter(event => event.to !== null).slice(0, EVENTS) ?? [];
  if (!data) return null;
  return <section className="mon-events" data-testid="events">
    <header><h3>{t("monitoring.events")}</h3><button type="button" className="mon-link" onClick={onAll}>{t("monitoring.allEvents")}</button></header>
    {!events.length ? <p className="mon-quiet">{t("monitoring.noEvents")}</p> : <Items items={events.map(event => ({ key: event.id, name: text.nameOf(event), when: moment(event.from), note: text.note(event),
      pick: () => onEvent(event.id), what: [text.what(event), text.length(event)].filter(Boolean).join(" · ") }))} />}
  </section>;
}

const TONES: Record<string, string> = { err: "monitoring.failing" };
export function CheckList({ onPick }: { onPick: (nodeId: string) => void }) {
  const { t } = useTranslation(), { NODES } = useDorack();
  const infoOf = (node: LabNode, key: string) => checkInfo(node as never, key);
  const checks = checksOf(NODES as Nodes, (node, key) => infoOf(node, key).status), few = checks.length <= CHECKS;
  const [open, setOpen] = useState(false);
  if (!checks.length) return null;
  const count = (status: string) => checks.filter(check => check.status === status).length, ok = count("ok"), err = count("err"), rest = checks.length - ok - err;
  const rows = checks.map(check => ({ ...check, info: infoOf(NODES[check.nodeId] as LabNode, check.checkKey) })), names = rows.map(row => row.info.name);
  return <section className="mon-checks" data-testid="checks">
    <header><h3>{t("monitoring.checks")}</h3>
      <span className="mon-quiet">{ok === checks.length ? t("monitoring.allOk", { count: ok })
        : [t("monitoring.okCount", { count: ok }), err > 0 && t("monitoring.failedCount", { count: err }), rest > 0 && t("monitoring.otherCount", { count: rest })].filter(Boolean).join(" · ")}</span>
      {!few && <button type="button" className="mon-link" aria-expanded={open} onClick={() => setOpen(!open)}>{t(open ? "monitoring.hideList" : "monitoring.showList")}</button>}
    </header>
    {(few || open) && <ul>{rows.map(({ key, nodeId, checkKey, status, info }) => <li key={key}><button type="button" onClick={() => onPick(nodeId)}>
      <i className="mon-dot" data-tone={status} aria-hidden="true" />
      {/* Two of one program need the name of where they run. */}
      <span>{info.name}{checkKey !== "infra" && names.indexOf(info.name) !== names.lastIndexOf(info.name) && <small> {NODES[nodeId].name}</small>}<i className="mon-unseen">, {t(TONES[status] ?? "status." + status)}</i></span>
      <em>{status === "ok" ? info.reading?.latencyMs != null && info.reading.latencyMs + " ms" : t(TONES[status] ?? "status." + status)}</em>
    </button></li>)}</ul>}
  </section>;
}

/** Machines nobody collects anything from, with the way to change that. */
export function MachineList({ nodes, onConnect }: { nodes: LabNode[]; onConnect?: (node: LabNode) => void }) {
  const { t } = useTranslation();
  return <ul className="mon-machines">{nodes.map(node => {
    const probe = node.meta.probe;
    return <li key={node.uid}><NodeIcon node={node} size={22} /><b>{node.name}</b>
      <span className="mon-quiet">{probe ? t("monitoring.checkedBy", { check: checkName(probe.type) + (probe.type === "tcp" && probe.port ? " " + probe.port : "") }) : t("status.unmonitored")}</span>
      {onConnect && <button type="button" className="mon-link" onClick={() => onConnect(node)} aria-label={t("monitoring.connectNode", { name: node.name })}>{t("monitoring.connect")}</button>}</li>;
  })}</ul>;
}
export function Missing({ nodes, onConnect }: { nodes: LabNode[]; onConnect?: (node: LabNode) => void }) {
  const { t } = useTranslation(), [open, setOpen] = useState(false);
  if (!nodes.length) return null;
  return <section className="mon-missing" data-testid="missing">
    <p><b>{t("monitoring.without", { count: nodes.length })}</b>
      {!open && <span className="mon-quiet">{nodes.slice(0, 6).map(node => node.name).join(", ") + (nodes.length > 6 ? " +" + (nodes.length - 6) : "")}</span>}
      <button type="button" className="mon-link" aria-expanded={open} onClick={() => setOpen(!open)}>{t(open ? "monitoring.hideList" : onConnect ? "monitoring.connectSome" : "monitoring.showList")}</button></p>
    {open && <MachineList nodes={nodes} onConnect={onConnect} />}
  </section>;
}
