// How a CloudNativePG cluster reads as a database cluster.
//
// The node type says what the thing is (`k8s_database`), never which operator
// runs it. Another operator is another file like this one and another key in
// the probe, with the same observed fields.
//
// Read from the operator's own object rather than by signing in: instances,
// primary, version and backups are all in there, and no password is needed.

import type { HealthStatus, ProbeResult } from "../types.js";

type Get = <T>(path: string) => Promise<T>;

const HEALTHY = "Cluster in healthy state";
const PLUGIN = "barman-cloud.cloudnative-pg.io";

export const cnpgPath = (ns: string, name = "") =>
  `/apis/postgresql.cnpg.io/v1/namespaces/${ns}/clusters${name && "/" + name}`;

const condition = (cluster: any, type: string) =>
  (cluster?.status?.conditions ?? []).find((c: any) => c?.type === type);

// The tag of the running image has the full version. An image named by digest
// only has none, and then the operator still knows the major version.
export function cnpgEngine(cluster: any): string {
  // ‼ Without the digest: that starts with a digit often enough to pass for a version.
  const image = String(cluster?.status?.image ?? cluster?.spec?.imageName ?? "").split("@")[0]!;
  const version = image.match(/:(\d+(?:\.\d+)*)[^/:]*$/)?.[1] ?? cluster?.status?.pgDataImageInfo?.majorVersion;
  return version ? `PostgreSQL ${version}` : "PostgreSQL";
}

// Stopped on purpose. That is neither healthy nor an outage.
const hibernated = (cluster: any) => cluster?.metadata?.annotations?.["cnpg.io/hibernation"] === "on";
const wanted = (cluster: any): number => cluster?.spec?.instances ?? cluster?.status?.instances ?? 0;

// ‼ Counted on the pods, not taken from the operator. Its count is only as
// fresh as the operator itself: with the operator down it went on saying two
// of three were ready while none was. Its word is for when the pods cannot be
// read. Pods of its jobs and connection poolers carry the same cluster label.
function ready(cluster: any, pods?: any[]): number {
  if (!pods) return cluster?.status?.readyInstances ?? 0;
  return pods.filter(({ metadata, status }: any) => {
    const labels = metadata?.labels ?? {};
    return labels["cnpg.io/cluster"] === cluster?.metadata?.name && !labels["cnpg.io/jobRole"] && !labels["cnpg.io/poolerName"] &&
      (status?.conditions ?? []).some((c: any) => c?.type === "Ready" && c.status === "True");
  }).length;
}

// Its pods can be gone altogether, and then no pod is there to be not ready.
export const cnpgShort = (cluster: any, pods: any[]) => !hibernated(cluster) && ready(cluster, pods) < wanted(cluster);

// One line of the namespace reading: enough to pick a cluster from.
export const cnpgSummary = (cluster: any, pods?: any[]) => ({
  name: String(cluster?.metadata?.name ?? "?"), operator: "cnpg", engine: cnpgEngine(cluster),
  ready: ready(cluster, pods), instances: wanted(cluster),
});

const latest = (times: unknown[]) =>
  times.filter((t): t is string => typeof t === "string" && Number.isFinite(Date.parse(t)))
    .sort((a, b) => Date.parse(b) - Date.parse(a))[0];

// ‼ Only what this cluster is set up to back up. The operator reports
// "Continuous archiving is working" for a cluster without any backup, because
// there was nothing to archive and so nothing failed. Shown as it is, that
// line promises a backup which does not exist. And a database that is backed
// up some other way, such as a pg_dump CronJob, must not look unprotected.
async function backups(ns: string, cluster: any, g: Get) {
  const { backup, plugins } = cluster?.spec ?? {};
  const active = (plugins ?? []).filter((p: any) => p?.enabled !== false &&
    (p?.isWALArchiver === true || (p?.name === PLUGIN && p?.parameters?.barmanObjectName)));
  const store = backup?.barmanObjectStore;
  const method = [
    store && "Built-in Barman Cloud",
    ...active.map((p: any) => p.name === PLUGIN ? "Barman Cloud plugin" : String(p.name)),
    backup?.volumeSnapshot && "Volume snapshot",
  ].filter(Boolean) as string[];
  if (!method.length) return {};

  const { status } = cluster;
  const succeeded = [status?.lastSuccessfulBackup, ...Object.values(status?.lastSuccessfulBackupByMethod ?? {})];
  const failed = [status?.lastFailedBackup];
  const last = condition(cluster, "LastBackupSucceeded");
  // The plugin keeps its times in its own object, under the name of the server.
  let readable = true;
  for (const plugin of active.filter((p: any) => p.name === PLUGIN)) {
    const { barmanObjectName, serverName } = plugin.parameters ?? {};
    if (!barmanObjectName) continue;
    try {
      const doc = await g<any>(`/apis/barmancloud.cnpg.io/v1/namespaces/${ns}/objectstores/${barmanObjectName}`);
      const window = doc?.status?.serverRecoveryWindow?.[serverName || cluster?.metadata?.name];
      succeeded.push(window?.lastSuccessfulBackupTime);
      failed.push(window?.lastFailedBackupTime);
    } catch {
      readable = false;
    }
  }
  // A backup by a plugin leaves its result here as well.
  if (last?.status === "True") succeeded.push(last.lastTransitionTime);
  const good = latest(succeeded), bad = latest(failed);
  const failing = last?.status === "False" && last.reason !== "BackupStarted";
  const archives = !!store || active.some((p: any) => p.isWALArchiver === true);
  const archiving = archives ? condition(cluster, "ContinuousArchiving") : undefined;
  return {
    backup: method,
    lastBackup: good ?? (readable ? "none yet" : undefined),
    // An old failure that a later backup made up for is no news.
    failedBackup: failing ? bad ?? last.lastTransitionTime : bad && (!good || Date.parse(bad) > Date.parse(good)) ? bad : undefined,
    archiving: !archives ? undefined : archiving?.status === "True" ? "working" : archiving?.status === "False" ? "failing" : "not started",
    failing,
  };
}

export async function probeCnpg(ns: string, name: string, g: Get, latency: () => number): Promise<ProbeResult> {
  const [cluster, pods] = await Promise.all([
    g<any>(cnpgPath(ns, name)),
    g<any>(`/api/v1/namespaces/${ns}/pods?labelSelector=cnpg.io/cluster=${name}`).then(r => r?.items as any[] | undefined, () => undefined),
  ]);
  const { spec, status } = cluster ?? {};
  const { failing, ...backup } = await backups(ns, cluster, g);
  const count = ready(cluster, pods), want = wanted(cluster);
  // Every key every time: what is left out here would keep its last reading.
  const observed: Record<string, unknown> = {
    engine: cnpgEngine(cluster), operator: "CloudNativePG", instances: `${count} / ${want}`,
    primary: status?.currentPrimary || undefined,
    storage: spec?.storage?.size && spec.storage.size + (spec.walStorage?.size ? ` (WAL ${spec.walStorage.size})` : ""),
    backup: undefined, lastBackup: undefined, failedBackup: undefined, archiving: undefined, ...backup,
  };
  const result = (state: HealthStatus, message: string): ProbeResult => ({ status: state, latencyMs: latency(), message, observed });

  if (hibernated(cluster)) return result("unknown", "hibernated");

  const phase: string | undefined = status?.phase;
  const steady = phase === HEALTHY;
  const problems = [
    !steady && phase, failing && "last backup failed", backup.archiving === "failing" && "WAL archiving failed",
  ].filter(Boolean);
  const message = [`${count}/${want} instances ready`, ...problems].join(" · ");
  if (/unrecoverable/i.test(phase ?? "")) return result("err", message);
  // Until it had a first primary, nothing ready means it is being created.
  if (!count && want > 0) return result(status?.currentPrimary ? "err" : "warn", message);
  return result(count < want || !steady || problems.length ? "warn" : "ok", message);
}

// Which "no" it was. Asked for one object, 404 with a Status document means
// the object is gone; without one, the cluster has no such API at all.
export function cnpgFailure(message: string): { status: HealthStatus; message: string } {
  if (/^k8s 403 /.test(message)) return { status: "unknown", message: "not allowed to read database clusters" };
  if (/^k8s 404 /.test(message)) return /page not found/.test(message)
    ? { status: "unknown", message: "CloudNativePG is not installed" }
    : { status: "err", message: "database cluster not found" };
  return { status: "unknown", message };
}
