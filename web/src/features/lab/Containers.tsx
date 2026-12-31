import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/lib/auth/AuthProvider";
import { fetchNodeAgent, type ContainerView } from "@/lib/data-source/api";
import { useDorack } from "@/lib/data-source/DorackData";
import { uniqueSlug } from "@/lib/slug";
import { isAgentProbe } from "../../../../api/src/agents/policy";
import { agentKey } from "./agent";
import { asSoftware, containerNode, containerSlug, imageName, placedNode } from "./collected";
import { program } from "./node-detail-schema";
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
  const { canEdit } = useAuth();
  const { NODES, archivedNodes, createNode } = useDorack();
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState("");
  const [failed, setFailed] = useState("");
  const { data } = useQuery({ queryKey: agentKey(node.uid), queryFn: () => fetchNodeAgent(node.uid),
    enabled: isAgentProbe(node.meta.probe), refetchInterval: 5000 });
  const agent = data?.agent, list = agent?.containers;
  if (!agent || agent.docker?.state !== "on" || !list) return null;

  const nodes = Object.values(NODES) as SoftwareNode[];
  const stateOf = (c: ContainerView) => c.state === "running" ? t("containers.state." + (c.health === "unhealthy" ? "unhealthy" : "running"))
    : t("containers.state." + c.state, { defaultValue: c.state }) + (c.exitCode ? ` (${c.exitCode})` : "");
  async function add(c: ContainerView) {
    if (busy) return;
    setBusy(c.name);
    setFailed("");
    try {
      const taken = new Set([...nodes, ...archivedNodes].map(n => n.id));
      await createNode(containerNode(node, c, uniqueSlug(containerSlug(c.name), taken)));
    } catch { setFailed(c.name); }
    setBusy("");
  }
  const total = agent.docker.total ?? list.length;
  const rows = [...list].sort((a, b) => (a.project ?? "").localeCompare(b.project ?? "") || a.name.localeCompare(b.name));
  return <section className="nd-section containers">
    <div className="nd-section-h"><span>{t("containers.title")} <span className="nd-section-c">{total}</span></span></div>
    {!list.length && <p>{t("containers.none")}</p>}
    <ul>{(all ? rows : rows.slice(0, SHOWN)).map(c => {
      const placed = placedNode(node, c, nodes);
      const about = [stateOf(c), program(node, c.program ?? "")?.name ?? imageName(c), c.version, c.project];
      return <li key={c.name} data-state={tone(c)} data-container={c.name}>
        <span className="containers-dot" aria-hidden="true" />
        <div><strong>{c.name}</strong><p title={c.image}>{about.filter(Boolean).join(" · ")}</p></div>
        {placed ? <button className="sw-link" aria-label={t("containers.open", { name: placed.name })}
          onClick={() => onJump(placed.id)}>{t("containers.onMap")}</button>
          : asSoftware(node, c, list) ? <small>{t("containers.asSoftware")}</small>
          : canEdit && <button className="nf-btn" disabled={!!busy} aria-label={t("containers.addNamed", { name: c.name })}
            onClick={() => add(c)}>{t(busy === c.name ? "containers.adding" : "containers.add")}</button>}
        {failed === c.name && <p role="alert">{t("containers.failed")}</p>}
      </li>;
    })}</ul>
    {rows.length > SHOWN && <button className="sw-link" aria-expanded={all} onClick={() => setAll(!all)}>
      {all ? t("sw.fold") : t("containers.more", { count: rows.length - SHOWN })}</button>}
    {all && total > list.length && <p>{t("containers.cut", { count: total - list.length })}</p>}
  </section>;
}
