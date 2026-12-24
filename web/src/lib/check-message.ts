import type { TFunction } from "i18next";

// The API reports what the network said ("connect ECONNREFUSED …"). Say what
// that means; anything else, such as "HTTP 503", already reads as it is.
const reasons: [RegExp, string][] = [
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

export function checkMessage(t: TFunction, message?: string): string | undefined {
  // How many instances are ready, and then what else is going on.
  const [count, ...rest] = message?.split(" · ") ?? [];
  const ready = count?.match(/^(\d+\/\d+) instances ready$/);
  if (ready) return [t("checkMessage.dbReady", { value: ready[1] }), ...rest.map(part => checkMessage(t, part))].join(" · ");
  for (const [pattern, reason] of message ? reasons : []) {
    const found = message!.match(pattern);
    if (found) return t("checkMessage." + reason, { value: found[1] });
  }
  return message;
}
