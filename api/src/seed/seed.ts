// Realistic synthetic homelab demo seed — showcases multi-host Kubernetes
// `runs_on` relationships, workload vs `platform` namespace tier grouping,
// discovered Services/CronJobs/PVCs, fault roll-ups, and cross-tree proxy
// edges without probing real networks.
//
// All IPv4 addresses strictly use RFC 5737 documentation blocks (`192.0.2.0/24`,
// `198.51.100.0/24`, `203.0.113.0/24`) and `example.com` domains so zero
// private LAN ranges ever appear in the repository.
//
// Usage:
//   tsx src/seed/seed.ts           # idempotent insert (keeps existing rows)
//   tsx src/seed/seed.ts --reset   # wipes nodes/edges/alerts and reseeds fresh
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db/index.js";
import { nodes, edges, runbooks, alerts } from "../db/schema.js";

const seedNodes = [
  // ── Physical network & compute spine ───────────────────────────────
  {
    id: "router",
    type: "router",
    name: "Edge Router",
    status: "ok" as const,
    tags: ["net:core"],
    meta: {
      manual: {
        vendor: "Sample Vendor",
        ip: "192.0.2.1",
        lanCidr: "192.0.2.0/24",
      },
    },
  },
  {
    id: "hv-01",
    type: "host",
    parentId: "router",
    name: "Hypervisor 01",
    status: "ok" as const,
    tags: ["zone:rack-a"],
    meta: {
      software: ["proxmox-ve"],
      manual: { hostname: "hv-01", ip: "192.0.2.11", role: "hypervisor" },
    },
  },
  {
    id: "hv-02",
    type: "host",
    parentId: "router",
    name: "Hypervisor 02",
    status: "ok" as const,
    tags: ["zone:rack-b"],
    meta: {
      software: ["proxmox-ve"],
      manual: { hostname: "hv-02", ip: "192.0.2.12", role: "hypervisor" },
    },
  },
  {
    id: "nas",
    type: "host",
    parentId: "router",
    name: "Storage NAS",
    status: "ok" as const,
    tags: ["storage"],
    meta: { manual: { hostname: "nas-01", ip: "192.0.2.20", role: "storage" } },
  },
  {
    id: "nas-media-share",
    type: "share",
    parentId: "nas",
    name: "nfs-media",
    status: "ok" as const,
    meta: { manual: { protocol: "NFS", size: "12 TiB", export: "/export/media", path: "/mnt/media" } },
  },
  {
    id: "vm-cp-01",
    type: "vm",
    parentId: "hv-01",
    name: "k8s-cp-01",
    status: "ok" as const,
    meta: { manual: { vmId: 101, ip: "192.0.2.31", os: "Debian 12" } },
  },
  {
    id: "vm-wk-01",
    type: "vm",
    parentId: "hv-01",
    name: "k8s-worker-01",
    status: "ok" as const,
    meta: { manual: { vmId: 102, ip: "192.0.2.32", os: "Debian 12" } },
  },
  {
    id: "vm-wk-02",
    type: "vm",
    parentId: "hv-02",
    name: "k8s-worker-02",
    status: "ok" as const,
    meta: { manual: { vmId: 201, ip: "192.0.2.33", os: "Debian 12" } },
  },

  // ── Independent logical Kubernetes cluster (linked via `runs_on` edges) ──
  {
    id: "k8s-cluster",
    type: "k8s_cluster",
    name: "Homelab K8s",
    status: "ok" as const,
    tags: ["env:lab"],
    meta: {
      manual: {
        distribution: "kubeadm",
        cni: "Cilium",
        podCidr: "198.51.100.0/24",
        serviceCidr: "203.0.113.0/24",
      },
    },
  },

  // Workload namespaces (remain direct children on the map)
  {
    id: "ns-app",
    type: "k8s_namespace",
    parentId: "k8s-cluster",
    name: "app",
    status: "ok" as const,
    tags: ["env:lab"],
    meta: { orderIdx: 1000 },
  },
  {
    id: "svc-app-web",
    type: "k8s_service",
    parentId: "ns-app",
    name: "web-frontend",
    status: "ok" as const,
    meta: {},
  },
  {
    id: "svc-app-api",
    type: "k8s_service",
    parentId: "ns-app",
    name: "core-api",
    status: "ok" as const,
    meta: {},
  },
  {
    id: "pvc-app-uploads",
    type: "k8s_pvc",
    parentId: "ns-app",
    name: "app-uploads",
    status: "ok" as const,
    meta: {},
  },
  {
    id: "cron-app-backup",
    type: "k8s_cronjob",
    parentId: "ns-app",
    name: "nightly-db-backup",
    status: "warn" as const,
    meta: { manual: { target: "core-api postgres" } },
  },

  {
    id: "ns-media",
    type: "k8s_namespace",
    parentId: "k8s-cluster",
    name: "media",
    status: "ok" as const,
    meta: { orderIdx: 2000 },
  },
  {
    id: "svc-jellyfin",
    type: "k8s_service",
    parentId: "ns-media",
    name: "jellyfin",
    status: "ok" as const,
    meta: {},
  },
  {
    id: "svc-immich",
    type: "k8s_service",
    parentId: "ns-media",
    name: "immich-server",
    status: "ok" as const,
    meta: {},
  },
  {
    id: "cron-media-scan",
    type: "k8s_cronjob",
    parentId: "ns-media",
    name: "library-scan",
    status: "ok" as const,
    meta: { manual: { target: "nfs-media" } },
  },

  // Platform namespaces (`manual.tier = "platform"` -> folded into `TIER · Platform`)
  {
    id: "ns-ingress",
    type: "k8s_namespace",
    parentId: "k8s-cluster",
    name: "ingress-nginx",
    status: "ok" as const,
    meta: { orderIdx: 3000, manual: { tier: "platform" } },
  },
  {
    id: "svc-ingress-lb",
    type: "k8s_service",
    parentId: "ns-ingress",
    name: "ingress-controller",
    status: "ok" as const,
    meta: {},
  },

  {
    id: "ns-cert",
    type: "k8s_namespace",
    parentId: "k8s-cluster",
    name: "cert-manager",
    status: "ok" as const,
    meta: { orderIdx: 4000, manual: { tier: "platform" } },
  },
  {
    id: "svc-cert-webhook",
    type: "k8s_service",
    parentId: "ns-cert",
    name: "cert-manager-webhook",
    status: "ok" as const,
    meta: {},
  },
  {
    id: "cron-cert-audit",
    type: "k8s_cronjob",
    parentId: "ns-cert",
    name: "acme-renew-audit",
    status: "ok" as const,
    meta: {},
  },

  {
    id: "ns-argocd",
    type: "k8s_namespace",
    parentId: "k8s-cluster",
    name: "argocd",
    status: "ok" as const,
    meta: { orderIdx: 5000, manual: { tier: "platform" } },
  },
  {
    id: "svc-argocd-server",
    type: "k8s_service",
    parentId: "ns-argocd",
    name: "argocd-server",
    status: "ok" as const,
    meta: {},
  },
  {
    id: "svc-argocd-repo",
    type: "k8s_service",
    parentId: "ns-argocd",
    name: "argocd-repo-server",
    status: "ok" as const,
    meta: {},
  },

  {
    id: "ns-monitoring",
    type: "k8s_namespace",
    parentId: "k8s-cluster",
    name: "monitoring",
    status: "ok" as const,
    meta: { orderIdx: 6000, manual: { tier: "platform" } },
  },
  {
    id: "svc-prometheus",
    type: "k8s_service",
    parentId: "ns-monitoring",
    name: "prometheus",
    status: "ok" as const,
    meta: {},
  },
  {
    id: "svc-grafana",
    type: "k8s_service",
    parentId: "ns-monitoring",
    name: "grafana",
    status: "ok" as const,
    meta: {},
  },
  {
    id: "svc-alertmanager",
    type: "k8s_service",
    parentId: "ns-monitoring",
    name: "alertmanager",
    status: "ok" as const,
    meta: {},
  },

  // ── External dependency & hosted app ───────────────────────────────
  {
    id: "ext-dns",
    type: "external_service",
    name: "Cloudflare DNS",
    status: "ok" as const,
    meta: {
      manual: {
        provider: "Cloudflare",
        scope: "DNS & ACME DNS-01 challenge",
        endpoint: "https://dash.example.com",
      },
    },
  },
  {
    id: "app-status",
    type: "hosted_app",
    name: "Public Status Page",
    status: "ok" as const,
    meta: {
      manual: {
        platform: "Cloudflare Pages",
        url: "https://status.example.com",
        deployedVersion: "0.1.10",
      },
    },
  },
];

const seedEdges = [
  // Multi-host Kubernetes cluster relationships (`runs_on`)
  { sourceId: "k8s-cluster", targetId: "vm-cp-01", type: "runs_on" },
  { sourceId: "k8s-cluster", targetId: "vm-wk-01", type: "runs_on" },
  { sourceId: "k8s-cluster", targetId: "vm-wk-02", type: "runs_on" },
  // Cross-tree workload & platform edges (exercise proxy re-routing when folded)
  { sourceId: "svc-jellyfin", targetId: "nas-media-share", type: "mounts" },
  { sourceId: "svc-ingress-lb", targetId: "svc-app-web", type: "routes" },
  { sourceId: "svc-app-web", targetId: "svc-app-api", type: "depends" },
  { sourceId: "svc-cert-webhook", targetId: "ext-dns", type: "depends" },
  { sourceId: "app-status", targetId: "svc-ingress-lb", type: "depends" },
];

const seedRunbooks = [
  {
    id: "welcome",
    title: "Welcome to Dorack",
    category: "sop" as const,
    status: "completed" as const,
    markdown:
      "# Welcome\n\nDorack shows your servers, virtual machines, Kubernetes and apps on one map. This runbook is an example. Replace it with your own notes.\n\nSee [[node:k8s-cluster]] and [[node:ns-app]] for sample topology links.",
    nodeRefs: ["k8s-cluster", "ns-app"],
  },
];

const seedAlerts = [
  {
    severity: "warn" as const,
    title: "nightly-db-backup retry warning (demo)",
    detail: "Synthetic sample alert inside the collapsed app namespace (`+4 · 1`).",
    nodeId: "cron-app-backup",
    age: "12m",
  },
];

async function main() {
  const reset = process.argv.includes("--reset");
  if (reset) {
    console.log("[seed] --reset requested: clearing edges, nodes, and alerts…");
    await db.delete(edges);
    await db.delete(alerts);
    await db.delete(nodes);
  }

  console.log("[seed] inserting nodes…");
  await db.insert(nodes).values(seedNodes).onConflictDoNothing();

  console.log("[seed] inserting edges…");
  for (const e of seedEdges) {
    const existing = await db
      .select({ id: edges.id })
      .from(edges)
      .where(
        and(
          eq(edges.sourceId, e.sourceId),
          eq(edges.targetId, e.targetId),
          eq(edges.type, e.type),
        ),
      );
    if (existing.length === 0) {
      await db.insert(edges).values(e);
    }
  }

  console.log("[seed] inserting runbooks…");
  await db.insert(runbooks).values(seedRunbooks).onConflictDoNothing();

  console.log("[seed] replacing demo alerts…");
  await db.delete(alerts).where(isNull(alerts.eventKind));
  await db.insert(alerts).values(seedAlerts);
  console.log(`[seed] done (${seedNodes.length} nodes, ${seedEdges.length} edges)`);
  process.exit(0);
}

main().catch((err) => {
  console.error("[seed] failed:", err);
  process.exit(1);
});
