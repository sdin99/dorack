import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { fetchAgents, type AgentView } from "@/lib/data-source/api";
import { useDorack } from "@/lib/data-source/DorackData";
import { HealthAge } from "@/features/lab/HealthAge";
import { isAgentProbe } from "../../../../api/src/agents/policy";
import "./Agents.css";

const quiet = ({ state }: AgentView) => state === "lost" || state === "stopped";

export function Agents() {
  const { t, i18n } = useTranslation();
  const { NODES } = useDorack();
  const navigate = useNavigate();
  const { data, isError } = useQuery({ queryKey: ["agents"], queryFn: fetchAgents, refetchInterval: 5000 });
  const lost = data?.filter(quiet).length ?? 0;
  const when = (at: string) => {
    const date = new Date(at);
    return date.toDateString() === new Date().toDateString() ? date.toLocaleTimeString(i18n.language, { timeStyle: "short" })
      : date.toLocaleString(i18n.language, { dateStyle: "medium", timeStyle: "short" });
  };
  return <section className="settings-panel agents">
    <h2 className="settings-panel-title">{t("agent.title")}</h2>
    {isError && <p role="alert" className="settings-err">{t("agent.listFailed")}</p>}
    {!data ? !isError && <p role="status">{t("agent.loading")}</p> : !data.length ? <div className="agents-none">
      <strong>{t("agent.none")}</strong><p>{t("agent.noneHint")}</p>
    </div> : <>
      <p className="agents-count">{t("agent.connected", { count: data.length - lost })}
        {lost > 0 && <> · <span>{t("agent.lost", { count: lost })}</span></>}</p>
      <ul>{data.map(agent => {
        const node = NODES[agent.nodeId];
        const state = agent.state === "ok" ? null : agent.state === "lost" && agent.lastSeenAt
          ? t("agent.lostAt", { time: when(agent.lastSeenAt) }) : t("agent.state." + agent.state);
        return <li key={agent.id} data-state={agent.status} data-agent={agent.nodeId}>
          <span className="agents-dot" aria-hidden="true" />
          <div>
            <strong>{agent.nodeName}</strong>{agent.host?.os && <small>{agent.host.os}</small>}
            <p>{[agent.version, state && <b key="state">{state}</b>,
              !quiet(agent) && agent.docker && agent.docker.state !== "none" && t("agent.docker.short." + agent.docker.state),
              !quiet(agent) && agent.lastSeenAt && <HealthAge key="age" iso={agent.lastSeenAt} />,
              node && !isAgentProbe(node.meta.probe) && t("agent.unused")]
              .filter(Boolean).map((part, i) => <span key={i}>{i > 0 && " · "}{part}</span>)}</p>
          </div>
          <button className="settings-btn" aria-label={t("agent.manageNode", { name: agent.nodeName })}
            onClick={() => navigate("/?node=" + encodeURIComponent(agent.nodeId),
              { state: { monitorTarget: { node: agent.nodeUid, id: "infra" } } })}>{t("agent.manage")}</button>
        </li>;
      })}</ul>
    </>}
  </section>;
}
