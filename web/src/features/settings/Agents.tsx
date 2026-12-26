import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { fetchAgents, stopAgentUpdates, type AgentView } from "@/lib/data-source/api";
import { useDorack } from "@/lib/data-source/DorackData";
import { NOTES } from "@/features/lab/agent";
import { canUpdate, failureOf, UpdateAction, UpdateDialog, updatesKey, useUpdates, type Updates } from "@/features/lab/AgentUpdate";
import { HealthAge } from "@/features/lab/HealthAge";
import { isAgentProbe, isSilent } from "../../../../api/src/agents/policy";
import { AGENT_VERSION, wayToUpdate } from "../../../../api/src/agents/release";
import "./Agents.css";

type Listed = Awaited<ReturnType<typeof fetchAgents>>[number];
const quiet = ({ state }: AgentView) => isSilent(state);
const JUST_MS = 10 * 60_000;

/** What can be done for all of them, or is being done. */
function UpdateBar({ agents, updates: { batch, second } }: { agents: Listed[]; updates: Updates }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const client = useQueryClient();
  const [chosen, setChosen] = useState<Listed[] | null>(null);
  const ready = agents.filter(canUpdate), waiting = agents.filter(agent => wayToUpdate(agent) && !quiet(agent));
  const done = batch?.hosts.filter(host => host.state === "done").length ?? 0, total = batch?.hosts.length ?? 0;
  const failed = batch?.hosts.find(host => host.state === "failed");
  const broke = failed && total > 1 && agents.some(agent => agent.id === failed.agentId && failureOf(agent)) ? failed : null;
  if (!batch?.running && !waiting.length) return null;
  const all = (label: string) => ready.length > 0 && second &&
    <button className="settings-btn settings-btn--primary" onClick={() => setChosen(ready)}>{t(label)}</button>;
  return <div className="agents-bar" data-testid="agents-bar">
    <div role="status">
      <strong>{batch?.running ? t("agent.update.running", { version: batch.version }) : broke ? t("agent.update.failed", { name: broke.nodeName })
        : t("agent.update.available", { version: AGENT_VERSION })}</strong>
      <p>{batch?.running ? t(batch.hosts.some(host => host.state === "queued") || total === 1 ? "agent.update.progress" : "agent.update.lastOne", { total, done })
        : broke ? t("agent.update.failedHint", { total, done, left: total - done })
        : !ready.length ? t("agent.update.byHand") : second === false ? t("agent.update.needSecond")
        : t(ready.length > 1 ? "agent.update.many" : "agent.update.single", { count: ready.length })}</p>
    </div>
    <div className="agents-acts">
      {batch?.running ? batch.hosts.some(host => host.state === "queued") && <button className="settings-btn" onClick={async () => {
        await stopAgentUpdates().catch(() => {});
        await client.invalidateQueries({ queryKey: updatesKey });
      }}>{t("agent.update.stop")}</button> : <>
        {!broke && <a className="settings-btn" href={NOTES} target="_blank" rel="noreferrer">{t("agent.update.notes")}</a>}
        {ready.length > 0 && second === false ? <button className="settings-btn settings-btn--primary" onClick={() => navigate("/settings/account")}>{t("agent.update.setSecond")}</button>
          : all(broke ? "agent.update.rest" : ready.length > 1 ? "agent.update.all" : "agent.update.do")}
      </>}
    </div>
    {chosen && <UpdateDialog agents={chosen} onClose={() => setChosen(null)} />}
  </div>;
}

export function Agents() {
  const { t, i18n } = useTranslation();
  const { NODES } = useDorack();
  const navigate = useNavigate();
  const { data, isError } = useQuery({ queryKey: ["agents"], queryFn: fetchAgents, refetchInterval: 5000 });
  const updates = useUpdates();
  const lost = data?.filter(quiet).length ?? 0;
  const when = (at: string) => {
    const date = new Date(at);
    return date.toDateString() === new Date().toDateString() ? date.toLocaleTimeString(i18n.language, { timeStyle: "short" })
      : date.toLocaleString(i18n.language, { dateStyle: "medium", timeStyle: "short" });
  };
  /** Where this host stands with the new version, instead of its everyday news. */
  const news = (agent: Listed) => {
    const place = updates.batch?.running ? updates.batch.hosts.find(host => host.agentId === agent.id) : undefined;
    if (place?.state === "sent") return [<span key="now" className="agents-busy">{t("agent.update.now", { version: updates.batch!.version })}</span>];
    if (place?.state === "queued") return [agent.version, t("agent.update.waiting")];
    const last = agent.lastUpdate;
    if (last?.state === "done" && last.version === agent.version && Date.now() - Date.parse(last.at) < JUST_MS) return [agent.version, t("agent.update.just")];
    const way = wayToUpdate(agent), failure = failureOf(agent);
    if (!way || quiet(agent)) return null;
    if (failure) return [agent.version, <b key="failed">{t("agent.update.reason." + failure.reason)}</b>];
    return [agent.version, <b key="new" className="agent-new">{t("agent.update.short", { version: AGENT_VERSION })}</b>,
      way === "command" && t("agent.update." + (!agent.update ? "old" : agent.update.state === "http" ? "plain" : "refusedHere"))];
  };
  return <section className="settings-panel agents">
    <h2 className="settings-panel-title">{t("agent.title")}</h2>
    {isError && <p role="alert" className="settings-err">{t("agent.listFailed")}</p>}
    {!data ? !isError && <p role="status">{t("agent.loading")}</p> : !data.length ? <div className="agents-none">
      <strong>{t("agent.none")}</strong><p>{t("agent.noneHint")}</p>
    </div> : <>
      <p className="agents-count">{t("agent.connected", { count: data.length - lost })}
        {lost > 0 && <> · <span>{t("agent.lost", { count: lost })}</span></>}</p>
      <UpdateBar agents={data} updates={updates} />
      <ul>{data.map(agent => {
        const node = NODES[agent.nodeId];
        const state = agent.state === "ok" ? null : ["lost", "shutdown", "quit"].includes(agent.state) && agent.lastSeenAt
          ? t(`agent.${agent.state}At`, { time: when(agent.lastSeenAt) }) : t("agent.state." + agent.state);
        const parts = !state && news(agent);
        return <li key={agent.id} data-state={failureOf(agent) && agent.status === "ok" ? "warn" : agent.status} data-agent={agent.nodeId}>
          <span className="agents-dot" aria-hidden="true" />
          <div>
            <strong>{agent.nodeName}</strong>{agent.host?.os && <small>{agent.host.os}</small>}
            <p>{(parts || [agent.version, state && <b key="state">{state}</b>,
              !quiet(agent) && agent.docker && agent.docker.state !== "none" && t("agent.docker.short." + agent.docker.state),
              !quiet(agent) && agent.lastSeenAt && <HealthAge key="age" iso={agent.lastSeenAt} />,
              node && !isAgentProbe(node.meta.probe) && t("agent.unused")])
              .filter(Boolean).map((part, i) => <span key={i}>{i > 0 && " · "}{part}</span>)}</p>
          </div>
          <div className="agents-acts">
            <UpdateAction agent={agent} updates={updates} />
            <button className="settings-btn" aria-label={t("agent.manageNode", { name: agent.nodeName })}
              onClick={() => navigate("/?node=" + encodeURIComponent(agent.nodeId),
                { state: { monitorTarget: { node: agent.nodeUid, id: "infra" } } })}>{t("agent.manage")}</button>
          </div>
        </li>;
      })}</ul>
    </>}
  </section>;
}
