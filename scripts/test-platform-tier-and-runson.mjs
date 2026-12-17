// Unit + deliberate-breakage tests for H2:
//   1. Map-only virtual Platform namespace grouping (`__platform__:<clusterId>`)
//      when a cluster owns >= 2 platform namespaces (`manual.tier` or
//      `observed.k8s.tier`), keeping < 2 flat and leaving raw sidebar NODES
//      untouched.
//   2. Bidirectional manual tier toggle (`nextManualTierForToggle`), including
//      overriding an in-cluster `sorack.dev/tier=platform` label.
//   3. Deep fault rollup + badgeCount (+N platform namespaces) + cross-tier
//      proxy edges + 2-hop auto-reveal (`revealAncestorsWithAnchor`).
//   4. Non-overlapping, non-nested 1-layer bounding boxes when BOTH
//      `TIER · Platform` and one of its child platform namespaces are expanded.
//   5. `runs_on` relationship edge wiring across App.tsx, TopologyFlow.tsx,
//      theme.css, global.css, en/common.json, ko/common.json.
//   6. `k8s.ts` tolerant `sorack.dev/tier` extraction & `seed.ts` RFC 5737
//      public-repo hygiene (zero private LAN IPs).
//
// Run:
//   node scripts/test-platform-tier-and-runson.mjs
//   node scripts/test-platform-tier-and-runson.mjs --self-test

import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PLATFORM_GROUP_PREFIX,
  isVirtualPlatformGroupId,
  clusterIdFromVirtualPlatformGroupId,
  isVirtualPlatformGroup,
  effectiveNamespaceTier,
  nextManualTierForToggle,
  synthesizePlatformTierMap,
  computeVisibleTopology,
  computeExpandedNamespaceBoxes,
  revealAncestorsWithAnchor,
} from "../web/src/lib/topology-collapse.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function buildH2Fixture() {
  const NODES = {
    router: { id: "router", type: "router", name: "Edge Router", status: "ok" },
    hv1: { id: "hv1", type: "host", parentId: "router", name: "Hypervisor 01", status: "ok" },
    hv2: { id: "hv2", type: "host", parentId: "router", name: "Hypervisor 02", status: "ok" },
    vm1: { id: "vm1", type: "vm", parentId: "hv1", name: "k8s-cp-01", status: "ok" },
    vm2: { id: "vm2", type: "vm", parentId: "hv2", name: "k8s-wk-02", status: "ok" },
    cluster: { id: "cluster", type: "k8s_cluster", name: "Homelab K8s", status: "ok" },

    // 2 workload namespaces
    "ns-app": { id: "ns-app", type: "k8s_namespace", parentId: "cluster", name: "app", status: "ok" },
    "svc-web": { id: "svc-web", type: "k8s_service", parentId: "ns-app", name: "web", status: "ok" },

    // 3 platform namespaces (mix of manual.tier and observed.k8s.tier)
    "ns-ing": {
      id: "ns-ing",
      type: "k8s_namespace",
      parentId: "cluster",
      name: "ingress-nginx",
      status: "ok",
      meta: { manual: { tier: "platform" } },
    },
    "svc-ing": { id: "svc-ing", type: "k8s_service", parentId: "ns-ing", name: "ingress-lb", status: "ok" },

    "ns-cert": {
      id: "ns-cert",
      type: "k8s_namespace",
      parentId: "cluster",
      name: "cert-manager",
      status: "ok",
      meta: { observed: { k8s: { tier: "platform" } } },
    },
    "cron-cert": { id: "cron-cert", type: "k8s_cronjob", parentId: "ns-cert", name: "acme-renew", status: "err" },

    "ns-mon": {
      id: "ns-mon",
      type: "k8s_namespace",
      parentId: "cluster",
      name: "monitoring",
      status: "ok",
      meta: { manual: { tier: "platform" } },
    },
    "svc-prom": { id: "svc-prom", type: "k8s_service", parentId: "ns-mon", name: "prometheus", status: "ok" },
    "svc-graf": { id: "svc-graf", type: "k8s_service", parentId: "ns-mon", name: "grafana", status: "ok" },

    extdns: { id: "extdns", type: "external_service", name: "Cloudflare DNS", status: "ok" },
  };

  const EDGES = [
    { id: "r1", sourceId: "cluster", targetId: "vm1", type: "runs_on" },
    { id: "r2", sourceId: "cluster", targetId: "vm2", type: "runs_on" },
    { id: "e1", sourceId: "svc-ing", targetId: "svc-web", type: "routes" },
    { id: "e2", sourceId: "cron-cert", targetId: "extdns", type: "depends" },
  ];

  return { NODES, EDGES };
}

export function runSuite(impl, sources) {
  const { NODES, EDGES } = buildH2Fixture();
  const gid = `${PLATFORM_GROUP_PREFIX}cluster`;

  for (const [meta, tier] of [
    [{}, "unclassified"],
    [{ observed: { tier: "custom" } }, "unclassified"],
    [{ observed: { tier: " WORKLOAD " } }, "workload"],
    [{ manual: { tier: "legacy" }, observed: { k8s: { tier: "platform" } } }, "platform"],
  ]) assert(impl.effectiveNamespaceTier({ type: "k8s_namespace", name: "monitoring", meta }) === tier,
    "Unlabelled, unsupported and manually overridden namespaces must stay distinct");

  // 1. Threshold guard: < 2 platform namespaces must NOT synthesize a wrapper
  const singlePlat = {
    cluster: NODES.cluster,
    "ns-app": NODES["ns-app"],
    "ns-ing": NODES["ns-ing"],
  };
  const singleRes = impl.synthesizePlatformTierMap(singlePlat, "Platform");
  assert(
    !singleRes.mapNodes[gid] && singleRes.virtualGroupIds.size === 0,
    "single platform namespace must stay flat without a redundant wrapper",
  );

  // 2. Bidirectional manual tier toggle (manual-only & overriding observed label)
  assert(
    impl.effectiveNamespaceTier(NODES["ns-cert"]) === "platform",
    "observed.k8s.tier=platform must resolve to platform tier",
  );
  const ungroupObserved = impl.nextManualTierForToggle(NODES["ns-cert"]);
  assert(
    ungroupObserved === "workload",
    `ungrouping an observed platform namespace must write explicit "workload", got ${ungroupObserved}`,
  );
  const overriddenCert = {
    ...NODES["ns-cert"],
    meta: { ...NODES["ns-cert"].meta, manual: { tier: ungroupObserved } },
  };
  assert(
    impl.effectiveNamespaceTier(overriddenCert) === "workload",
    "manual.tier=workload must override observed.k8s.tier=platform",
  );
  assert(
    impl.nextManualTierForToggle(overriddenCert) === null,
    "re-grouping an overridden observed-platform namespace must clear manual.tier (null)",
  );
  assert(
    impl.nextManualTierForToggle(NODES["ns-ing"]) === null,
    "ungrouping a manual-only platform namespace must clear manual.tier (null)",
  );
  assert(
    impl.nextManualTierForToggle(NODES["ns-app"]) === "platform",
    "grouping a workload namespace must write manual.tier=platform",
  );

  // 3. >= 2 platform namespaces synthesize virtual group card without mutating raw NODES
  const { mapNodes, virtualGroupIds } = impl.synthesizePlatformTierMap(NODES, "Platform");
  assert(NODES["ns-ing"].parentId === "cluster", "raw NODES must remain untouched for flat sidebar tree");
  assert(virtualGroupIds.has(gid) && impl.isVirtualPlatformGroup(mapNodes[gid]), "virtual platform group must exist");
  assert(mapNodes[gid].parentId === "cluster", "virtual platform group must sit under cluster");
  assert(
    mapNodes["ns-ing"].parentId === gid &&
      mapNodes["ns-cert"].parentId === gid &&
      mapNodes["ns-mon"].parentId === gid,
    "all 3 platform namespaces must reparent under virtual group in mapNodes",
  );
  assert(mapNodes["ns-app"].parentId === "cluster", "workload namespace must stay directly under cluster");
  assert(mapNodes[gid].status === "err", `virtual group status must reflect deep child err, got ${mapNodes[gid].status}`);

  // 4. Default collapse, badgeCount (+3 namespaces), deep fault rollup, and cross-tier proxy edges
  const t0 = impl.computeVisibleTopology(mapNodes, EDGES, {});
  assert(t0.visibleIds.has(gid) && t0.collapsedSet.has(gid), "virtual platform group must start visible & collapsed");
  assert(!t0.visibleIds.has("ns-ing") && !t0.visibleIds.has("svc-prom"), "platform namespaces and workloads must start hidden");

  const gRoll = t0.rollupByParent.get(gid);
  assert(gRoll && gRoll.badgeCount === 3, `Platform badgeCount must equal 3 grouped namespaces, got ${gRoll?.badgeCount}`);
  assert(gRoll.hiddenCount === 7, `Platform hiddenCount must include 3 ns + 4 workloads (7), got ${gRoll.hiddenCount}`);
  assert(gRoll.errCount === 1 && gRoll.worstStatus === "err", "Platform rollup must surface deep cronjob err");

  // Multi-host `runs_on` edges stay direct with their dbIds intact
  const runsOn1 = t0.proxiedEdges.find((e) => e.sourceId === "cluster" && e.targetId === "vm1" && e.type === "runs_on");
  const runsOn2 = t0.proxiedEdges.find((e) => e.sourceId === "cluster" && e.targetId === "vm2" && e.type === "runs_on");
  assert(runsOn1?.dbId === "r1" && runsOn2?.dbId === "r2", "multi-host runs_on edges must remain direct and preserve dbIds");

  const folded = impl.computeVisibleTopology(mapNodes, EDGES, { cluster: true }).rollupByParent.get("cluster");
  assert(folded.errCount === 1, "a nested platform rollup must not count as a real failure");
  for (const size of [49, 50, 73]) {
    const nodes = { root: { id: "root", type: "k8s_namespace" } };
    for (let i = 1; i < size; i++) {
      nodes[i] = { id: String(i), parentId: "root", type: "k8s_service", status: "ok" };
    }
    nodes[1].currentHealth = { status: "warn", extraFailures: ["db", "redis"] };
    nodes[2].status = "warn";
    nodes[3].currentHealth = { status: "maintenance", extraFailures: ["api"] };
    nodes[4].status = "err";
    nodes[4].currentHealth = { status: "unknown" };
    const tree = impl.computeVisibleTopology(nodes, [], {});
    const roll = tree.rollupByParent.get("root");
    assert(roll.hiddenCount === size - 1 && roll.errCount === 1 && roll.warnCount === 1,
      "count unique current failures at every cluster size");
    assert(impl.computeVisibleTopology(nodes, [], { root: false }).visibleIds.size === size,
      "large namespaces must still allow full expansion");
  }

  // Cross-tier edge `svc-ing -> svc-web` proxies to `TIER · Platform -> ns-app`!
  const crossProxy = t0.proxiedEdges.find(
    (e) => e.sourceId === gid && e.targetId === "ns-app" && e.type === "routes",
  );
  assert(crossProxy && crossProxy.isProxied && crossProxy.dbId === null, "hidden platform service route must proxy from virtual Platform group to collapsed ns-app");

  // 5. 2-hop auto-reveal: selecting `svc-prom` unfolds BOTH `__platform__:cluster` and `ns-mon`, anchored on `__platform__:cluster`
  const rev2 = impl.revealAncestorsWithAnchor(mapNodes, "svc-prom", {});
  assert(
    rev2 &&
      rev2.nextOverrides[gid] === false &&
      rev2.nextOverrides["ns-mon"] === false &&
      rev2.anchorId === gid,
    `selecting deep platform service must unfold both virtual group and namespace with anchor=${gid}, got ${JSON.stringify(rev2)}`,
  );

  // 6. Side-by-side 1-layer bounding boxes (zero nested double-boxes when both Platform and ns-mon are expanded!)
  const overridesBoth = { [gid]: false, "ns-mon": false };
  const tBoth = impl.computeVisibleTopology(mapNodes, EDGES, overridesBoth);
  const positions = new Map([
    // Column X3 (x = 616): platform namespaces
    ["ns-ing", { x: 616, y: 24 }],
    ["ns-cert", { x: 616, y: 124 }],
    ["ns-mon", { x: 616, y: 224 }],
    // Column X4 (x = 912): monitoring workloads (ranksep=96 -> 616 + 200 + 96 = 912)
    ["svc-prom", { x: 912, y: 174 }],
    ["svc-graf", { x: 912, y: 274 }],
  ]);
  const boxes = impl.computeExpandedNamespaceBoxes({
    NODES: mapNodes,
    visibleIds: tBoth.visibleIds,
    collapsedSet: tBoth.collapsedSet,
    positions,
    nodeWidth: 200,
    nodeHeight: 64,
  });
  const tierBox = boxes.find((b) => b.parentId === gid);
  const monBox = boxes.find((b) => b.parentId === "ns-mon");
  assert(tierBox && tierBox.kindLabel === "TIER" && tierBox.isTierGroup, "expanded Platform group must emit TIER box");
  assert(monBox && monBox.kindLabel === "NS" && !monBox.isTierGroup, "expanded monitoring namespace must emit NS box");
  const horizGap = monBox.x - (tierBox.x + tierBox.width);
  assert(
    horizGap >= 40,
    `TIER box must NOT nest around NS box (expected horizontal gap >= 40px, got ${horizGap}px)`,
  );

  // 7. Source & security hygiene checks across k8s.ts, seed.ts, App.tsx, TopologyFlow.tsx, global.css, i18n
  if (sources) {
    const en = JSON.parse(sources.enJson);
    const ko = JSON.parse(sources.koJson);
    assert(
      en.edgeActions?.create?.runs_on &&
        ko.edgeActions?.create?.runs_on &&
        en.nodeActions?.markPlatformTier &&
        ko.nodeActions?.markPlatformTier,
      "en/ko common.json: missing runs_on or markPlatformTier translations",
    );
    assert(
      impl.clusterIdFromVirtualPlatformGroupId(gid) === "cluster" &&
        impl.clusterIdFromVirtualPlatformGroupId("ns-app") === null,
      "clusterIdFromVirtualPlatformGroupId must extract cluster id only from virtual platform group ids",
    );
    assert(
      sources.connections.includes('"runs_on"') &&
        sources.appTsx.includes("relationTypes as EDGE_TYPE_CHOICES") &&
        sources.appTsx.includes("EDGE_TYPE_CHOICES.map") &&
        sources.editor.includes("...relationTypes") &&
        sources.appTsx.includes("toggle-platform-tier") &&
        sources.appTsx.includes("add-platform-ns") &&
        sources.appTsx.includes("open-parent-cluster") &&
        sources.appTsx.includes("ungroup-all-platform"),
      "App.tsx: must include runs_on, toggle-platform-tier, and dedicated Platform group context menu options",
    );
    assert(
      en.nodeActions?.addPlatformNamespace &&
        ko.nodeActions?.addPlatformNamespace &&
        en.nodeActions?.openParentCluster &&
        ko.nodeActions?.openParentCluster &&
        en.nodeActions?.ungroupPlatformAll &&
        ko.nodeActions?.ungroupPlatformAll,
      "en/ko common.json: missing Platform group context menu translations",
    );
    assert(
      sources.topologyFlowTsx.includes("synthesizePlatformTierMap") &&
        sources.topologyFlowTsx.includes("runs_on:") &&
        sources.topologyFlowTsx.includes("isVirtualPlatformGroupId"),
      "TopologyFlow.tsx: must wire synthesizePlatformTierMap, runs_on style, and virtual group click/drag guards",
    );
    // H2b invariant: toggleNodeCollapse must ONLY be invoked via SorackNode's
    // right-edge +N / − button (`onToggleCollapse: () => toggleNodeCollapse(...)`),
    // NEVER inside onNodeClick or onNodeContextMenu!
    const toggleCalls = [...sources.topologyFlowTsx.matchAll(/\btoggleNodeCollapse\s*\(/g)];
    assert(
      toggleCalls.length === 1,
      `TopologyFlow.tsx: toggleNodeCollapse() must only be called from onToggleCollapse button (found ${toggleCalls.length} callsite(s))`,
    );
    assert(
      sources.themeCss.includes("--runs-on:") &&
        sources.globalCss.includes(".sorack-edge-label--runs_on") &&
        sources.globalCss.includes(".nd-rel-verb--runs_on"),
      "theme.css and global.css: must define --runs-on token and edge/detail verb classes",
    );
    assert(
      sources.k8sTs.includes("export function extractNamespaceTier") &&
        sources.k8sTs.includes("sorack.dev/tier") &&
        sources.k8sTs.includes("/api/v1/namespaces/${ns}"),
      "k8s.ts: must tolerantly read sorack.dev/tier from /api/v1/namespaces/${ns}",
    );
    const privateIpRe =
      /\b(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3})\b/;
    assert(
      !privateIpRe.test(sources.seedTs),
      "seed.ts: must strictly use RFC 5737 documentation IPs (zero 10.x / 192.168.x / 172.16-31.x / 100.64-127.x)",
    );
    assert(
      sources.seedTs.includes('type: "runs_on"') &&
        sources.seedTs.includes('tier: "platform"') &&
        sources.seedTs.includes('"--reset"'),
      "seed.ts: must include multi-host runs_on edges, platform tier namespaces, and --reset flag",
    );
  }
}

const realImpl = {
  isVirtualPlatformGroupId,
  clusterIdFromVirtualPlatformGroupId,
  isVirtualPlatformGroup,
  effectiveNamespaceTier,
  nextManualTierForToggle,
  synthesizePlatformTierMap,
  computeVisibleTopology,
  computeExpandedNamespaceBoxes,
  revealAncestorsWithAnchor,
};

const sources = {
  enJson: readFileSync(resolve(root, "web/src/i18n/locales/en/common.json"), "utf8"),
  koJson: readFileSync(resolve(root, "web/src/i18n/locales/ko/common.json"), "utf8"),
  connections: readFileSync(resolve(root, "web/src/lib/connection.ts"), "utf8"),
  editor: readFileSync(resolve(root, "web/src/features/lab/ConnectionEditor.tsx"), "utf8"),
  appTsx: readFileSync(resolve(root, "web/src/App.tsx"), "utf8"),
  topologyFlowTsx: readFileSync(resolve(root, "web/src/features/topology-flow/TopologyFlow.tsx"), "utf8"),
  themeCss: readFileSync(resolve(root, "web/src/styles/theme.css"), "utf8"),
  globalCss: readFileSync(resolve(root, "web/src/styles/global.css"), "utf8"),
  k8sTs: readFileSync(resolve(root, "api/src/health/adapters/k8s.ts"), "utf8"),
  seedTs: readFileSync(resolve(root, "api/src/seed/seed.ts"), "utf8"),
};

if (process.argv.includes("--self-test")) {
  const mutations = [
    {
      name: "single platform namespace wrongly wrapped into redundant folder",
      fn: () =>
        runSuite(
          {
            ...realImpl,
            synthesizePlatformTierMap: (raw) => ({
              mapNodes: { ...raw, [`${PLATFORM_GROUP_PREFIX}cluster`]: { id: `${PLATFORM_GROUP_PREFIX}cluster`, isVirtual: true } },
              virtualGroupIds: new Set([`${PLATFORM_GROUP_PREFIX}cluster`]),
            }),
          },
          sources,
        ),
    },
    {
      name: "null manual.tier fails to override observed.k8s.tier=platform",
      fn: () =>
        runSuite(
          {
            ...realImpl,
            nextManualTierForToggle: (n) => (effectiveNamespaceTier(n) === "platform" ? null : "platform"),
          },
          sources,
        ),
    },
    {
      name: "TIER box nests around child NS box instead of staying 1-layer",
      fn: () =>
        runSuite(
          {
            ...realImpl,
            computeExpandedNamespaceBoxes: (args) =>
              computeExpandedNamespaceBoxes(args).map((b) =>
                b.isTierGroup ? { ...b, width: b.width + 400 } : b,
              ),
          },
          sources,
        ),
    },
    {
      name: "private 10.x LAN IP leaked into seed.ts",
      fn: () =>
        runSuite(realImpl, {
          ...sources,
          seedTs: sources.seedTs.replace("192.0.2.1", ["10", "0", "0", "1"].join(".")),
        }),
    },
    {
      name: "runs_on omitted from shared relationTypes",
      fn: () =>
        runSuite(realImpl, {
          ...sources,
          connections: sources.connections.replace(', "runs_on"', ""),
        }),
    },
    {
      name: "virtual group guard omitted from TopologyFlow.tsx",
      fn: () =>
        runSuite(realImpl, {
          ...sources,
          topologyFlowTsx: sources.topologyFlowTsx.replaceAll("isVirtualPlatformGroupId", "ignoredGuard"),
        }),
    },
    {
      name: "right-click unexpectedly toggles collapse instead of opening options menu",
      fn: () =>
        runSuite(realImpl, {
          ...sources,
          topologyFlowTsx: sources.topologyFlowTsx.replace(
            "onNodeContextMenu={(e, node) => onNodeContextMenu?.(e, node.id)}",
            "onNodeContextMenu={(e, node) => { toggleNodeCollapse(node.id); onNodeContextMenu?.(e, node.id); }}",
          ),
        }),
    },
  ];

  for (const m of mutations) {
    let caught = false;
    try {
      m.fn();
    } catch (err) {
      caught = true;
      console.log(`  [mutation caught] ${m.name} -> ${err.message}`);
    }
    if (!caught) {
      console.error(`FAIL [self-test]: mutation "${m.name}" was not caught`);
      process.exit(1);
    }
  }
  console.log(`ok: all ${mutations.length} deliberate breakage mutations failed as expected`);
}

runSuite(realImpl, sources);
console.log("ok: H2 platform namespace tier grouping, runs_on edges, k8s tier extraction, and RFC 5737 seed verified");
