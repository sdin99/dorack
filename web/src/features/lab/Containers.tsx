import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { fetchNodeAgent, type ContainerView } from "@/lib/data-source/api";
import { useSorack } from "@/lib/data-source/SorackData";
import { slugify, uniqueSlug } from "@/lib/slug";
import { isAgentProbe, isContainerProbe } from "../../../../api/src/agents/policy";
import { agentKey } from "./agent";
import { program, softwareIds } from "./node-detail-schema";
import type { SoftwareNode } from "./software-settings";
import "./Containers.css";

const SHOWN = 6;

function tone(c: ContainerView) {
  if (c.state === "running") return c.health === "unhealthy" ? "warn" : "ok";
  return c.state === "restarting" || c.state === "paused" ? "warn" : "off";
}

// What runs in Docker on this host. Only what somebody picks becomes a node.
export function Containers({ node, onJump }: { node: SoftwareNode; onJump: (id: string) => void }) {
  const { t } = useTranslation();
  const { NODES, archivedNodes, createNode } = useSorack();
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState("");
  const [failed, setFailed] = useState("");
  const { data } = useQuery({ queryKey: agentKey(node.uid), queryFn: () => fetchNodeAgent(node.uid),
    enabled: isAgentProbe(node.meta.probe), refetchInterval: 5000 });
  const agent = data?.agent, list = agent?.containers;
  if (!agent || agent.docker?.state !== "on" || !list) return null;

  const nodes = Object.values(NODES) as SoftwareNode[];
  const onMap = (c: ContainerView) => nodes.find(n => isContainerProbe(n.meta.probe)
    && n.meta.probe.hostUid === node.uid && n.meta.probe.container === c.name)
    ?? nodes.find(n => n.parentId === node.id && n.name.toLowerCase() === c.name.toLowerCase());
  const asSoftware = (c: ContainerView) => !!c.program && softwareIds(node).includes(c.program)
    && list.filter(other => other.program === c.program).length === 1;
  const stateOf = (c: ContainerView) => c.state === "running" ? t("containers.state." + (c.health === "unhealthy" ? "unhealthy" : "running"))
    : t("containers.state." + c.state, { defaultValue: c.state }) + (c.exitCode ? ` (${c.exitCode})` : "");
  async function add(c: ContainerView) {
    if (busy) return;
    setBusy(c.name);
    setFailed("");
    try {
      const taken = new Set([...nodes, ...archivedNodes].map(n => n.id));
      await createNode({ id: uniqueSlug(slugify(c.name.replace(/[_.]+/g, "-")) || "container", taken),
        type: "container", name: c.name, parentId: node.id, status: "unknown", meta: {
          ...(c.program && { software: [c.program] }),
          probe: { type: "system", transport: "container", hostUid: node.uid, container: c.name },
        } });
    } catch { setFailed(c.name); }
    setBusy("");
  }
  const total = agent.docker.total ?? list.length;
  const rows = [...list].sort((a, b) => (a.project ?? "").localeCompare(b.project ?? "") || a.name.localeCompare(b.name));
  return <section className="nd-section containers">
    <div className="nd-section-h"><span>{t("containers.title")} <span className="nd-section-c">{total}</span></span></div>
    {!list.length && <p>{t("containers.none")}</p>}
    <ul>{(all ? rows : rows.slice(0, SHOWN)).map(c => {
      const placed = onMap(c);
      const about = [stateOf(c), program(node, c.program ?? "")?.name ?? c.image?.replace(/:[^/:]*$/, ""), c.version, c.project];
      return <li key={c.name} data-state={tone(c)} data-container={c.name}>
        <span className="containers-dot" aria-hidden="true" />
        <div><strong>{c.name}</strong><p title={c.image}>{about.filter(Boolean).join(" · ")}</p></div>
        {placed ? <button className="sw-link" aria-label={t("containers.open", { name: placed.name })}
          onClick={() => onJump(placed.id)}>{t("containers.onMap")}</button>
          : asSoftware(c) ? <small>{t("containers.asSoftware")}</small>
          : <button className="nf-btn" disabled={!!busy} aria-label={t("containers.addNamed", { name: c.name })}
            onClick={() => add(c)}>{t(busy === c.name ? "containers.adding" : "containers.add")}</button>}
        {failed === c.name && <p role="alert">{t("containers.failed")}</p>}
      </li>;
    })}</ul>
    {rows.length > SHOWN && <button className="sw-link" aria-expanded={all} onClick={() => setAll(!all)}>
      {all ? t("sw.fold") : t("containers.more", { count: rows.length - SHOWN })}</button>}
    {all && total > list.length && <p>{t("containers.cut", { count: total - list.length })}</p>}
  </section>;
}
