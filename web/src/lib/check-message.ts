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
  [/^scraped$/, "scraped"],
  [/^agent reporting$/, "agentOk"],
  [/^agent signal is late$/, "agentLate"],
  [/^two hosts report as the same agent$/, "agentDuplicate"],
  [/^agent stopped, the host still answers$/, "agentStopped"],
  [/^agent signal lost$/, "agentLost"],
  [/^waiting for the agent$/, "agentWaiting"],
  [/^no agent connected$/, "agentNone"],
];

export function checkMessage(t: TFunction, message?: string) {
  const reason = message && reasons.find(([pattern]) => pattern.test(message))?.[1];
  return reason ? t("checkMessage." + reason) : message;
}
