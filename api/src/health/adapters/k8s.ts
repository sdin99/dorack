// Kubernetes probe — namespace-level health + workload tallies.
//
// Unlike http/tcp (a single reachability check), this queries the in-cluster
// API for a namespace and returns rich `observed.k8s` data (pod/deploy/sts
// ready counts, service/ingress counts, a capped workload list) that the
// detail panel's countGrid / workloadList widgets render. Namespace status is
// derived from readiness: anything not ready → warn.
//
// Zero-dep on purpose (matches the project's net.Socket/scrypt choices): a
// small https client reads the projected ServiceAccount token + CA from the
// standard in-cluster paths. Needs the read-only RBAC in deploy/dev/rbac.yaml.

import https from "node:https";
import { readFileSync } from "node:fs";
import { cnpgFailure, cnpgPath, cnpgShort, cnpgSummary, probeCnpg } from "./cnpg.js";
import type { DiscoveredNode, HealthStatus, ProbeAdapter, ProbeConfig, ProbeContext, ProbeResult } from "../types.js";

const SA_DIR = "/var/run/secrets/kubernetes.io/serviceaccount";

// Read fresh each call: the projected token rotates on disk. Cheap (small
// files), and returns null when not running in-cluster so the adapter can
// degrade to "unknown" instead of throwing.
function inClusterConfig(): { host: string; port: string; token: string; ca: Buffer } | null {
  const host = process.env.KUBERNETES_SERVICE_HOST;
  if (!host) return null;
  const port = process.env.KUBERNETES_SERVICE_PORT || "443";
  try {
    const token = readFileSync(`${SA_DIR}/token`, "utf8").trim();
    const ca = readFileSync(`${SA_DIR}/ca.crt`);
    return { host, port, token, ca };
  } catch {
    return null;
  }
}

function k8sGet<T = any>(path: string, signal: AbortSignal, timeoutMs: number): Promise<T> {
  const cfg = inClusterConfig();
  if (!cfg) return Promise.reject(new Error("not running in-cluster (no service account)"));
  return new Promise<T>((resolve, reject) => {
    const req = https.request(
      {
        host: cfg.host,
        port: cfg.port,
        path,
        method: "GET",
        ca: cfg.ca,
        headers: { Authorization: `Bearer ${cfg.token}`, Accept: "application/json" },
        signal,
        timeout: timeoutMs,
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (body += c));
        res.on("end", () => {
          const code = res.statusCode ?? 0;
          if (code < 200 || code >= 300) {
            reject(new Error(`k8s ${code} on ${path}: ${body.slice(0, 160)}`));
            return;
          }
          try {
            resolve(JSON.parse(body) as T);
          } catch (e) {
            reject(e as Error);
          }
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error(`k8s timeout after ${timeoutMs}ms`)));
    req.on("error", (e) => reject(signal.aborted ? new Error(`k8s timeout after ${timeoutMs}ms`) : e));
    req.end();
  });
}

// A pod is "ready" when running with all containers ready (or completed).
function podReady(p: any): boolean {
  const phase = p?.status?.phase;
  if (phase === "Succeeded") return true;
  if (phase !== "Running") return false;
  const cs = p?.status?.containerStatuses ?? [];
  return cs.length > 0 && cs.every((c: any) => c.ready);
}

// ‼ A pod that a Job created is not a service instance, and counting it as
// one gets both numbers wrong.
//
// Measured on a namespace with 31 CronJobs: 7 pods Running, 39 Completed, 1
// Failed. The tally read "46/47 pods ready" — the 39 finished ones counted as
// ready, so the number said nothing about how much was actually serving — and
// the 1 Failed pod put the whole namespace into warn. That pod was the first
// attempt of a Job that then succeeded on its retry: `succeeded=1 failed=1`,
// backoffLimit 2, a Job that worked. The warning stayed until Kubernetes got
// round to garbage-collecting the failed attempt.
//
// So: one retry anywhere turned a namespace yellow for hours, and the more
// scheduled work a namespace did, the more often it happened. "A pod failed"
// is a fact; "the Job failed" is not the same fact, and the second is the one
// worth reporting.
function isJobPod(p: any): boolean {
  return (p?.metadata?.ownerReferences ?? []).some((o: any) => o?.kind === "Job");
}

// A Job's own verdict, from its conditions rather than its retry counters.
// `failed` counts attempts; a Job with failed=1 succeeded=1 is a success that
// needed two goes. The Failed condition is Kubernetes saying it gave up.
function jobOutcome(j: any): "succeeded" | "failed" | "active" {
  const conds = j?.status?.conditions ?? [];
  if (conds.some((c: any) => c?.type === "Failed" && c?.status === "True")) return "failed";
  if ((j?.status?.succeeded ?? 0) > 0) return "succeeded";
  return "active";
}

// The namespace tally, separated from the fetching so it can be checked
// against objects pulled from a real cluster.
// Reads an optional `dorack.dev/tier` label off a Namespace document so
// platform namespaces (ingress, cert-manager, argocd, monitoring, ...) can
// group themselves on the topology map without hard-coding names. Returned
// only when explicitly set on the Namespace; absence stays undefined rather
// than guessing from the namespace's name.
export function extractNamespaceTier(nsDoc: any): string | undefined {
  const raw = nsDoc?.metadata?.labels?.["dorack.dev/tier"];
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim().toLowerCase();
  return trimmed ? trimmed : undefined;
}

export function tallyNamespace(podItems: any[], depItems: any[], stsItems: any[], jobItems: any[]) {
  const servicePods = podItems.filter((p) => !isJobPod(p));
  const jobPods = podItems.length - servicePods.length;
  const podReadyN = servicePods.filter(podReady).length;
  const depReadyN = depItems.filter(ctrlReady).length;
  const stsReadyN = stsItems.filter(ctrlReady).length;

  const jobs = { succeeded: 0, failed: 0, active: 0 };
  for (const j of jobItems) jobs[jobOutcome(j)]++;

  const notReady =
    servicePods.length - podReadyN +
    (depItems.length - depReadyN) +
    (stsItems.length - stsReadyN) +
    jobs.failed;

  return { servicePods, jobPods, podReadyN, depReadyN, stsReadyN, jobs, notReady };
}
function podStatus(p: any): HealthStatus {
  const phase = p?.status?.phase;
  if (phase === "Succeeded") return "ok";
  if (phase === "Failed" || phase === "Unknown") return "err";
  return podReady(p) ? "ok" : "warn";
}
// A controller (Deployment/StatefulSet) is ready when ready replicas meet the
// desired count. Scaled-to-zero (0/0) counts as ready.
function ctrlReady(o: any): boolean {
  const want = o?.spec?.replicas ?? 0;
  const got = o?.status?.readyReplicas ?? 0;
  return got >= want;
}

const WORKLOAD_CAP = 12;

// Ports as a person reads them, not as the API returns them. A detail row is
// a label and a value; handing it an array of objects puts "[object Object]"
// on the screen.
function portsText(ports: any[]): string | undefined {
  if (!Array.isArray(ports) || ports.length === 0) return undefined;
  return ports
    .map((p) => `${p?.port ?? "?"}${p?.nodePort ? `:${p.nodePort}` : ""}/${p?.protocol ?? "TCP"}`)
    .join(", ");
}

function selectorText(sel: Record<string, string> | undefined): string | undefined {
  if (!sel || Object.keys(sel).length === 0) return undefined;
  return Object.entries(sel).map(([k, v]) => `${k}=${v}`).join(", ");
}

// ── one CronJob ────────────────────────────────────────────────────────────
//
// Exported for scripts/test-k8s-shapes.mjs, which feeds it objects pulled
// from a live cluster with kubectl. The mistakes in a mapping like this are
// field paths — `status.lastSuccessfulTime` against the real document, not
// against what I remember the API returning.
//
// The namespace probe already reads these facts, but it writes them into
// observed.k8s.cronjobs.items[] for the namespace's widgets. A node that IS a
// CronJob needs them as its own fields, and the detail renderer reads
// meta.observed[key] flat — so a nested blob never reaches it.
//
// ‼ Scored on the outcome of the last run, and only that. A failed run is a
// fact. Lateness is not: deciding a CronJob is overdue needs a threshold
// against its schedule, and a guessed one invents alerts on weekly jobs while
// missing hourly ones. `lastScheduleTime` is reported so a person can judge;
// the probe does not.
export async function probeCronJob(
  ns: string, name: string,
  g: <T>(p: string) => Promise<T>,
  latency: () => number,
): Promise<ProbeResult> {
  const cj = await g<any>(`/apis/batch/v1/namespaces/${ns}/cronjobs/${name}`);
  const suspended = cj?.spec?.suspend === true;
  const uid = cj?.metadata?.uid;

  // Jobs it owns, newest first. ownerReferences is the only reliable link —
  // the generated names are `<cronjob>-<timestamp>` but nothing guarantees it.
  let lastStatus: string | undefined;
  let lastJobFailed = false;
  let lastJobSucceeded = false;
  try {
    const jobs = await g<any>(`/apis/batch/v1/namespaces/${ns}/jobs`);
    const mine = (jobs?.items ?? [])
      .filter((j: any) => (j?.metadata?.ownerReferences ?? []).some((o: any) => o?.uid === uid))
      .sort((a: any, b: any) =>
        String(b?.metadata?.creationTimestamp ?? "").localeCompare(String(a?.metadata?.creationTimestamp ?? "")));
    const last = mine[0];
    if (last) {
      lastJobFailed = (last?.status?.failed ?? 0) > 0;
      lastJobSucceeded = (last?.status?.succeeded ?? 0) > 0;
      lastStatus = lastJobFailed ? "failed" : lastJobSucceeded ? "succeeded" : "running";
    }
  } catch {
    // Jobs unreadable (RBAC, or they have been garbage-collected). The
    // CronJob's own fields still stand; only the outcome is unknown, and
    // saying nothing about it beats inferring success from silence.
  }

  const observed: Record<string, unknown> = {
    schedule: cj?.spec?.schedule ?? undefined,
    suspend: suspended ? "yes" : "no",
    lastScheduleTime: cj?.status?.lastScheduleTime ?? undefined,
    lastSuccessfulTime: cj?.status?.lastSuccessfulTime ?? undefined,
    lastStatus,
  };

  let status: HealthStatus;
  let message: string;
  if (lastJobFailed) {
    status = "err";
    message = `last run failed (${cj?.status?.lastScheduleTime ?? "unknown time"})`;
  } else if (lastJobSucceeded) {
    status = "ok";
    message = `last run succeeded${cj?.status?.lastSuccessfulTime ? ` (${cj.status.lastSuccessfulTime})` : ""}`;
  } else if (suspended) {
    status = "unknown";
    message = "suspended — the schedule is paused, so there is nothing to judge";
  } else {
    // No Job left to read. That is the normal state, not an edge case:
    // successfulJobsHistoryLimit defaults to 3 and failedJobsHistoryLimit to
    // 1, so for most of the gap between runs there is nothing to ask. A probe
    // that answered `unknown` here would spend most of its life saying
    // nothing about a job that is running perfectly.
    //
    // The CronJob's own status answers the common case.
    // lastSuccessfulTime >= lastScheduleTime means the most recent scheduled
    // run finished successfully — a fact from the cluster, not an inference
    // about timing. Both are ISO-8601 in UTC, so lexical order is
    // chronological.
    //
    // ‼ Found by running this against a live cluster: alpha/db-backup said
    // "never run yet" while carrying a lastSuccessfulTime from forty minutes
    // earlier. "Could not determine" had been written as "did not happen",
    // which is the failure this file keeps being about.
    const sched = cj?.status?.lastScheduleTime;
    const succ = cj?.status?.lastSuccessfulTime;
    if (succ && (!sched || succ >= sched)) {
      status = "ok";
      message = `last scheduled run succeeded (${succ})`;
    } else if (sched) {
      // Something started after the last success and its Job is gone. It
      // failed, or it is still running, or it was cleaned up — those differ
      // and nothing available here separates them.
      status = "unknown";
      message = `started ${sched}, outcome unknown — its Job is no longer retained` +
        (succ ? ` (last success ${succ})` : "");
    } else {
      status = "unknown";
      message = "never run yet";
    }
  }
  return { status, latencyMs: latency(), message, observed };
}

// ── one Service ────────────────────────────────────────────────────────────
//
// Same gap as CronJob: k8s_service has declared clusterIP / ports / selector /
// endpoints since it was written and nothing has ever filled them, because the
// only k8s probe was namespace-shaped.
//
// Scored on whether anything is behind it. A Service with no ready endpoints
// resolves and answers nothing — which is a fact about now, not a threshold.
export async function probeService(
  ns: string, name: string,
  g: <T>(p: string) => Promise<T>,
  latency: () => number,
): Promise<ProbeResult> {
  const svc = await g<any>(`/api/v1/namespaces/${ns}/services/${name}`);
  let ready = 0;
  let endpointsKnown = false;
  try {
    const ep = await g<any>(`/api/v1/namespaces/${ns}/endpoints/${name}`);
    ready = (ep?.subsets ?? []).reduce((n: number, s: any) => n + (s?.addresses?.length ?? 0), 0);
    endpointsKnown = true;
  } catch {
    // Endpoints unreadable — report the Service's own fields and leave the
    // backing count out rather than printing a zero we did not observe.
  }

  const owner = (svc?.metadata?.ownerReferences ?? [])[0];
  const ownedBy = owner?.kind && owner?.name ? `${owner.kind}/${owner.name}` : undefined;

  const observed: Record<string, unknown> = {
    svc_type: svc?.spec?.type ?? undefined,
    clusterIP: svc?.spec?.clusterIP ?? undefined,
    ports: portsText(svc?.spec?.ports),
    selector: selectorText(svc?.spec?.selector),
    endpoints: endpointsKnown ? String(ready) : undefined,
    ownedBy,
  };

  if (!endpointsKnown) {
    return { status: "unknown", latencyMs: latency(), message: "service found; endpoints not readable", observed };
  }
  if (svc?.spec?.type === "ExternalName") {
    return { status: "ok", latencyMs: latency(), message: `ExternalName → ${svc?.spec?.externalName}`, observed };
  }
  if (ready > 0) {
    return { status: "ok", latencyMs: latency(), message: `${ready} endpoint(s)`, observed };
  }
  // ‼ Empty is only a fault if something was supposed to be there, and a
  // Service another object created does not decide that for itself.
  //
  // An operator put three of these on a map: the `-ro` Services of
  // single-instance CloudNativePG clusters. A cluster with one instance has
  // no read replica, so its read-only Service correctly has no endpoints —
  // and each one reported warn. The observation was right and the judgement
  // was not, because the question "is anything behind this?" belongs to the
  // owner, which knows how many instances it asked for.
  //
  // Same shape as scaled-to-zero counting as ready for a Deployment: intent
  // of zero is not failure. Here the intent lives somewhere this probe cannot
  // see, so it reports and does not score.
  if (ownedBy) {
    return {
      status: "unknown",
      latencyMs: latency(),
      message: `no endpoints — owned by ${ownedBy}, which decides whether that is expected`,
      observed,
    };
  }
  return { status: "warn", latencyMs: latency(), message: "no ready endpoints — nothing is behind this service", observed };
}

export const k8sAdapter: ProbeAdapter = {
  type: "k8s",
  async probe(config: ProbeConfig, ctx: ProbeContext): Promise<ProbeResult> {
    // Namespace from explicit config, else the node's name (k8s_namespace
    // nodes are named after the namespace).
    const ns = (config as any).namespace || ctx.node.name;
    const { cronjob, service, cnpg } = config as any;
    // They become parts of the path, so they may not hold more than a name.
    if (!ns || [ns, cronjob, service, cnpg].some(one => one && !/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i.test(String(one)))) {
      return { status: "unknown", message: "k8s probe needs a namespace (config.namespace or node name)" };
    }
    const start = performance.now();
    const g = <T,>(path: string): Promise<T> => k8sGet<T>(path, ctx.signal, ctx.timeoutMs);
    const latency = (): number => Math.round(performance.now() - start);

    // The shape is chosen by what the config names. `namespace` alone keeps
    // the original behaviour, so nothing that exists today changes.
    if (cnpg) {
      try {
        return await probeCnpg(ns, String(cnpg), g, latency);
      } catch (e) {
        return { ...cnpgFailure(e instanceof Error ? e.message : String(e)), latencyMs: latency() };
      }
    }
    if (cronjob || service) {
      const name = String(cronjob || service);
      try {
        return cronjob
          ? await probeCronJob(ns, name, g, latency)
          : await probeService(ns, name, g, latency);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        // A 404 is a statement about the cluster, not a broken probe: the
        // thing this node stands for is not there.
        return { status: /404/.test(msg) ? "err" : "unknown", latencyMs: latency(), message: msg };
      }
    }

    try {
      const [pods, deploys, sts, svcs, ings] = await Promise.all([
        g<any>(`/api/v1/namespaces/${ns}/pods`),
        g<any>(`/apis/apps/v1/namespaces/${ns}/deployments`),
        g<any>(`/apis/apps/v1/namespaces/${ns}/statefulsets`),
        g<any>(`/api/v1/namespaces/${ns}/services`),
        g<any>(`/apis/networking.k8s.io/v1/namespaces/${ns}/ingresses`),
      ]);

      // CronJobs are fetched separately and tolerantly, for two reasons.
      //
      // They were invisible before: between runs a CronJob has no pod, so a
      // survey of running workloads reports a namespace of nothing but
      // CronJobs as empty — and empty scored as healthy. Backups, renovate,
      // certificate renewal and media sync all live here, which is most of
      // what a homelab actually runs on a schedule.
      //
      // Tolerantly, because an existing install's ClusterRole does not grant
      // batch. Putting this in the Promise.all above would turn one 403 into
      // a failed probe for every namespace — the monitor going red about
      // itself, on clusters where nothing is wrong. A permission we do not
      // have has to read as "not observed", never as zero and never as an
      // outage.
      // Namespace metadata is fetched here alongside batch/v1 so an install
      // whose ClusterRole only grants namespaced workload resources (no `get`
      // on cluster-scoped `namespaces`) degrades gracefully instead of failing
      // the entire namespace probe.
      const batch = await Promise.allSettled([
        g<any>(`/apis/batch/v1/namespaces/${ns}/cronjobs`),
        g<any>(`/apis/batch/v1/namespaces/${ns}/jobs`),
        g<any>(`/api/v1/namespaces/${ns}`),
        // Most clusters have no such operator, and most installs from before
        // this have no permission to look. Neither is a fault.
        g<any>(cnpgPath(ns)),
      ]);
      const batchOf = (i: number): { items: any[] } | { denied: string } => {
        const r = batch[i];
        if (r.status === "fulfilled") return { items: r.value?.items ?? [] };
        const msg = r.reason instanceof Error ? r.reason.message : String(r.reason);
        return { denied: msg };
      };
      const cronRes = batchOf(0);
      const jobRes = batchOf(1);
      const cronItems: any[] = "items" in cronRes ? cronRes.items : [];
      const jobItems: any[] = "items" in jobRes ? jobRes.items : [];
      const dbRes = batchOf(3);
      const batchDenied = "denied" in cronRes || "denied" in jobRes;
      const nsDoc = batch[2].status === "fulfilled" ? batch[2].value : null;
      // An unreadable Namespace says nothing about its labels. Retain the
      // previous reading, but explicitly clear both copies on confirmed removal.
      const previous = ctx.node.meta?.observed as { k8s?: { tier?: unknown }; tier?: unknown } | undefined;
      const lastTier = previous?.k8s?.tier ?? previous?.tier;
      const observedTier = nsDoc?.metadata ? extractNamespaceTier(nsDoc) ?? null
        : typeof lastTier === "string" ? lastTier : null;

      const podItems: any[] = pods.items ?? [];
      const depItems: any[] = deploys.items ?? [];
      const stsItems: any[] = sts.items ?? [];
      const { servicePods, jobPods, podReadyN, depReadyN, stsReadyN, jobs, notReady } =
        tallyNamespace(podItems, depItems, stsItems, jobItems);

      // The list is about what is serving, so Job pods stay out of it — a
      // namespace running scheduled work would otherwise fill this with
      // finished attempts and push the one broken deployment off the end.
      const workloads = [...servicePods]
        .sort((a, b) => (podReady(a) ? 1 : 0) - (podReady(b) ? 1 : 0))
        .slice(0, WORKLOAD_CAP)
        .map((p) => ({ name: p?.metadata?.name ?? "?", kind: "Pod", status: podStatus(p) }));

      // Anything at all to judge? Previously `notReady === 0` meant "ok",
      // which made an empty namespace and a fully healthy one report the
      // same thing — and "empty" included every namespace whose workloads
      // this adapter could not enumerate. Finding nothing is not a clean
      // bill of health; it is the absence of an observation, and it has to
      // say so.
      const dbItems = "denied" in dbRes ? [] : dbRes.items;
      const dbShort = dbItems.filter((c) => cnpgShort(c, podItems)).length;
      const observedCount =
        podItems.length + depItems.length + stsItems.length + cronItems.length + jobItems.length + dbItems.length;

      let status: HealthStatus;
      let message: string;
      if (observedCount === 0) {
        status = "unknown";
        message = batchDenied
          ? `nothing observed in ${ns} (and batch/v1 was denied — the ClusterRole may need cronjobs/jobs)`
          : `nothing observed in ${ns} — the namespace is empty, or holds only kinds this probe does not read`;
      } else {
        status = notReady + dbShort > 0 ? "warn" : "ok";
        // Two sentences, because they answer two questions: how much of this
        // namespace is serving, and how its scheduled work went. Merging them
        // was what let 39 finished Job pods read as "ready".
        message = `${podReadyN}/${servicePods.length} pods ready`;
        const jobBits: string[] = [];
        if (jobs.failed > 0) jobBits.push(`${jobs.failed} failed`);
        if (jobs.active > 0) jobBits.push(`${jobs.active} running`);
        if (jobs.succeeded > 0) jobBits.push(`${jobs.succeeded} succeeded`);
        if (jobBits.length > 0) message += ` · jobs: ${jobBits.join(", ")}`;
        if (cronItems.length > 0) message += ` · ${cronItems.length} cronjob(s)`;
        if (dbShort > 0) message += ` · ${dbShort} database cluster(s) not ready`;
        if (batchDenied) message += " (cronjobs not readable)";
      }

      const k8s = {
        tier: observedTier,
        tierReadable: !!nsDoc?.metadata,
        pods: { ready: podReadyN, total: servicePods.length, fromJobs: jobPods },
        deployments: { ready: depReadyN, total: depItems.length },
        statefulsets: { ready: stsReadyN, total: stsItems.length },
        services: (() => {
          const items = svcs.items ?? [];
          const byOwner = new Map<string, number>();
          for (const svc of items) {
            const o = (svc?.metadata?.ownerReferences ?? [])[0];
            if (o?.kind && o?.name) byOwner.set(`${o.kind}/${o.name}`, (byOwner.get(`${o.kind}/${o.name}`) ?? 0) + 1);
          }
          // Owned Services do not become nodes, so the namespace is where
          // they stay visible — grouped by what made them, which is the only
          // grouping that means anything.
          return {
            count: items.length,
            owned: [...byOwner].map(([owner, count]) => ({ owner, count })),
          };
        })(),
        ingresses: { count: (ings.items ?? []).length },
        // Deliberately not scored yet. Deciding a CronJob is late needs its
        // schedule, and guessing a threshold here would invent alerts on
        // weekly jobs while missing hourly ones. The facts are surfaced so
        // the freshness work can use them; see docs/STATUS.md.
        cronjobs: "denied" in cronRes
          ? { observed: false, reason: "forbidden" }
          : {
              observed: true,
              total: cronItems.length,
              suspended: cronItems.filter((cj) => cj?.spec?.suspend === true).length,
              items: cronItems.slice(0, WORKLOAD_CAP).map((cj) => ({
                name: cj?.metadata?.name ?? "?",
                schedule: cj?.spec?.schedule ?? null,
                suspended: cj?.spec?.suspend === true,
                lastScheduleTime: cj?.status?.lastScheduleTime ?? null,
                lastSuccessfulTime: cj?.status?.lastSuccessfulTime ?? null,
              })),
            },
        // To pick from when somebody adds one to the map.
        databases: !("denied" in dbRes) ? { observed: true, items: dbRes.items.map((c) => cnpgSummary(c, podItems)) }
          : /^k8s 403 /.test(dbRes.denied) ? { observed: false, reason: "forbidden" } : undefined,
        jobs: "denied" in jobRes
          ? { observed: false, reason: "forbidden" }
          : { observed: true, total: jobItems.length, ...jobs },
        workloads,
      };

      // Discovery is opt-in per probe. Pointing a probe at a namespace and
      // having Dorack start creating nodes would be a surprise, and one that
      // writes to the map. Off unless asked.
      //
      // Only kinds a probe can judge on their own become nodes: a Service, a
      // CronJob and a database cluster have a probe mode, a Deployment does
      // not. A node nothing can say anything about sits grey forever, and a
      // map that is mostly grey is one nobody reads — see the counts above,
      // which is where Deployments and StatefulSets stay.
      let discovered: ProbeResult["discovered"];
      if ((config as { discover?: unknown }).discover === true) {
        const found: DiscoveredNode[] = [];
        const kindsRead: string[] = ["service"];
        for (const svc of svcs.items ?? []) {
          const name = svc?.metadata?.name;
          if (!name) continue;
          // A Service something else created is a way to reach that thing,
          // not a thing. Promoting it produces a node judged without the
          // context that decides whether it is healthy — and three per
          // database, on a cluster that makes one Service per role.
          // ownerReferences is the cluster saying so, not a guess.
          if ((svc?.metadata?.ownerReferences ?? []).length > 0) continue;
          found.push({ coordinate: { namespace: ns, kind: "service", name }, type: "k8s_service", name });
        }
        // ‼ Only claim to have read cronjobs when we did. batch/v1 is denied
        // on installs whose ClusterRole predates it, and a denied read looks
        // exactly like an empty namespace — the difference decides whether
        // the reconciler is allowed to mark anything gone.
        if (!("denied" in cronRes)) {
          kindsRead.push("cronjob");
          for (const cj of cronItems) {
            const name = cj?.metadata?.name;
            if (name) found.push({ coordinate: { namespace: ns, kind: "cronjob", name }, type: "k8s_cronjob", name });
          }
        }
        if (!("denied" in dbRes)) {
          kindsRead.push("cnpg");
          for (const { name } of dbRes.items.map((c) => cnpgSummary(c))) {
            found.push({ coordinate: { namespace: ns, kind: "cnpg", name }, type: "k8s_database", name });
          }
        }
        discovered = { nodes: found, kindsRead };
      }

      return { status, latencyMs: latency(), message, observed: { k8s, tier: observedTier }, discovered };
    } catch (e) {
      return { status: "err", latencyMs: latency(), message: e instanceof Error ? e.message : String(e) };
    }
  },
};
