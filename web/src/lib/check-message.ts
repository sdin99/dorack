import type { TFunction } from "i18next";

// The API reports what the network said ("connect ECONNREFUSED …"). Say what
// that means; anything else, such as "HTTP 503", already reads as it is.
const reasons: [RegExp, string][] = [
  // An API that answers with an error quotes a page of its own after it.
  [/^k8s (\d+) on /, "k8sError"],
  [/^proxmox (\d+) on /, "proxmoxError"],
  [/^node_exporter (\d+): /, "exporterError"],
  [/ECONNREFUSED|connection refused/i, "refused"],
  [/ENOTFOUND|EAI_AGAIN/, "name"],
  [/EHOSTUNREACH|ENETUNREACH|EHOSTDOWN/, "unreachable"],
  [/time(d )?out|ETIMEDOUT/i, "timeout"],
  [/ECONNRESET|EPIPE|UND_ERR_SOCKET|socket hang up/, "closed"],
  [/CERT_HAS_EXPIRED/, "expired"],
  [/CERT|certificate/i, "certificate"],
  [/ERR_SSL|EPROTO/, "tls"],
  [/^fetch failed$/, "failed"],
  [/^no node_exporter metrics$/, "noMetrics"],
  [/^not running in-cluster/, "cluster"],
  [/^proxmox not configured/, "proxmox"],
  [/^proxmox probe needs a node/, "needsProxmoxNode"],
  [/^k8s probe needs a namespace/, "needsNamespace"],
  [/^http probe missing url$/, "needsUrl"],
  [/^tcp probe needs host \+ port/, "needsPort"],
  [/^(proxmox probe needs a host|system probe needs host|MCP check needs|program check needs)/, "needsAddress"],
  [/^no adapter for probe type "(.*)"$/, "noAdapter"],
  [/^PostgreSQL target unavailable$/, "pgTarget"],
  [/^PostgreSQL check failed$/, "pgFailed"],
  [/^online$/, "online"],
  [/^connected$/, "connected"],
  [/^version (\S+)$/, "version"],
  [/^another program answers$/, "stranger"],
  [/^login required$/, "login"],
  [/^no MCP server at this address$/, "noMcp"],
  [/^redirected \(HTTP (\d+)\)$/, "moved"],
  [/^tools could not be listed$/, "noTools"],
  [/^MCP error (\S+)$/, "mcpError"],
  [/^scraped$/, "scraped"],
  [/^agent reporting$/, "agentOk"],
  [/^agent signal is late$/, "agentLate"],
  [/^two hosts report as the same agent$/, "agentDuplicate"],
  [/^agent stopped, the host still answers$/, "agentStopped"],
  [/^agent signal lost$/, "agentLost"],
  [/^waiting for the agent$/, "agentWaiting"],
  [/^no agent connected$/, "agentNone"],
  [/^container running$/, "containerRunning"],
  [/^container unhealthy$/, "containerUnhealthy"],
  [/^container restarting$/, "containerRestarting"],
  [/^container paused$/, "containerPaused"],
  [/^container stopped$/, "containerStopped"],
  [/^container stopped \(exit (\d+)\)$/, "containerExited"],
  [/^container not found$/, "containerGone"],
  [/^containers are not listed$/, "containerUnlisted"],
  [/^Docker does not answer$/, "dockerDown"],
  [/^the agent on its host is silent$/, "hostSilent"],
  [/^nothing observed in .* was denied/, "k8sEmptyDenied"],
  [/^nothing observed in /, "k8sEmpty"],
  [/^(\d+) cronjob\(s\)$/, "k8sCronJobs"],
  [/^(\d+) database cluster\(s\) not ready$/, "k8sDatabases"],
  [/^cronjobs not readable$/, "k8sCronDenied"],
  [/^service found; endpoints not readable$/, "serviceUnread"],
  [/^(\d+) endpoint\(s\)$/, "serviceReady"],
  [/^no ready endpoints/, "serviceEmpty"],
  [/^no endpoints — owned by (\S+),/, "serviceOwned"],
  [/^last run failed \((\d.*)\)$/, "cronFailedAt"],
  [/^last run failed/, "cronFailed"],
  [/^last (?:scheduled )?run succeeded \((.+)\)$/, "cronOkAt"],
  [/^last run succeeded$/, "cronOk"],
  [/^suspended — /, "cronSuspended"],
  [/^started (\S+), outcome unknown/, "cronUnknown"],
  [/^never run yet$/, "cronNever"],
  [/^hibernated$/, "dbHibernated"],
  [/^database cluster not found$/, "dbGone"],
  [/^not allowed to read database clusters$/, "dbForbidden"],
  [/^CloudNativePG is not installed$/, "dbNoOperator"],
  [/^last backup failed$/, "dbBackup"],
  [/^WAL archiving failed$/, "dbArchiving"],
  // The operator's own words for what it is doing.
  [/^Setting up primary$/, "dbCreating"],
  [/^Creating a new replica$/, "dbReplica"],
  [/^Waiting for the instances to become active$/, "dbStarting"],
  [/^Switchover in progress$/, "dbSwitchover"],
  [/^Failing over$/, "dbFailover"],
  [/^(Upgrading |Online upgrade )/, "dbUpgrade"],
  [/^Waiting for user action$/, "dbUser"],
  [/^Cluster is unrecoverable/, "dbUnrecoverable"],
];

// "jobs: 1 failed, 2 running, 3 succeeded"
const jobs = (t: TFunction, part: string) => t("checkMessage.k8sJobs", {
  value: part.slice(6).split(", ").map(one => { const [count, state] = one.split(" "); return t("checkMessage.k8sJob." + state, { value: count }); }).join(", "),
});
const time = (value?: string) => value && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value))
  ? new Date(value).toLocaleString(document.documentElement.lang) : value;

export function checkMessage(t: TFunction, message?: string): string | undefined {
  // How many are ready, and then what else is going on.
  const ready = message?.match(/^(\d+\/\d+) (instances|pods) ready/);
  if (ready) return [t(ready[2] === "pods" ? "checkMessage.podsReady" : "checkMessage.dbReady", { value: ready[1] }),
    ...message!.slice(ready[0].length).replace(/ \((cronjobs not readable)\)$/, " · $1").split(" · ").filter(Boolean)
      .map(part => part.startsWith("jobs: ") ? jobs(t, part) : checkMessage(t, part))].join(" · ");
  for (const [pattern, reason] of message ? reasons : []) {
    const found = message!.match(pattern);
    if (found) return t("checkMessage." + reason, { value: time(found[1]) });
  }
  return message;
}
