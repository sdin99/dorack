// Unit + deliberate-breakage tests for H1/H1b topology map collapse, fault
// roll-up, edge proxy, auto-reveal, anchor-pinned position stabilization,
// right-edge branch toggle CSS guards, and non-overlapping expanded namespace
// bounding boxes.
//
// Run:
//   node scripts/test-map-collapse.mjs
//   node scripts/test-map-collapse.mjs --self-test

import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  isDefaultMapCollapsed,
  isNodeMapCollapsed,
  revealAncestorsOverrides,
  revealAncestorsWithAnchor,
  computeAnchoredPositions,
  computeVisibleTopology,
  computeExpandedNamespaceBoxes,
} from "../web/src/lib/topology-collapse.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function buildFixture() {
  const NODES = {
    router: { id: "router", type: "router", name: "Edge Router", status: "ok" },
    host1: { id: "host1", type: "host", parentId: "router", name: "Host 01", status: "ok" },
    cluster: { id: "cluster", type: "k8s_cluster", name: "Prod K8s", status: "ok" },
    "ns-app": { id: "ns-app", type: "k8s_namespace", parentId: "cluster", name: "app", status: "ok" },
    "ns-mon": { id: "ns-mon", type: "k8s_namespace", parentId: "cluster", name: "monitoring", status: "ok" },
    "svc-web": { id: "svc-web", type: "k8s_service", parentId: "ns-app", name: "web", status: "ok" },
    "svc-api": { id: "svc-api", type: "k8s_service", parentId: "ns-app", name: "api", status: "warn" },
    "cron-bk": { id: "cron-bk", type: "k8s_cronjob", parentId: "ns-app", name: "db-backup", status: "err" },
    "svc-maint": {
      id: "svc-maint",
      type: "k8s_service",
      parentId: "ns-app",
      name: "legacy",
      status: "err",
      meta: { maintenance: true },
    },
    "svc-prom": { id: "svc-prom", type: "k8s_service", parentId: "ns-mon", name: "prometheus", status: "ok" },
    nas: { id: "nas", type: "share", parentId: "router", name: "NAS", status: "ok" },
    extdb: { id: "extdb", type: "external_service", name: "Managed DB", status: "ok" },
  };

  const EDGES = [
    { id: "e1", sourceId: "svc-web", targetId: "svc-api", type: "depends" },
    { id: "e2", sourceId: "svc-api", targetId: "nas", type: "mounts" },
    { id: "e3", sourceId: "svc-web", targetId: "extdb", type: "depends" },
    { id: "e4", sourceId: "svc-api", targetId: "extdb", type: "depends" },
    { id: "e5", sourceId: "cluster", targetId: "host1", type: "depends" },
  ];

  return { NODES, EDGES };
}

export function runSuite(impl, uiSources) {
  const { NODES, EDGES } = buildFixture();

  // 1. Default collapse scope: upper spine expanded, k8s_namespace with children collapsed
  assert(!impl.isDefaultMapCollapsed(NODES.cluster), "k8s_cluster must not default-collapse");
  assert(impl.isDefaultMapCollapsed(NODES["ns-app"]), "k8s_namespace must default-collapse");

  const t0 = impl.computeVisibleTopology(NODES, EDGES, {});
  assert(t0.visibleIds.has("router") && t0.visibleIds.has("host1"), "upper physical spine must stay visible");
  assert(t0.visibleIds.has("cluster") && t0.visibleIds.has("ns-app") && t0.visibleIds.has("ns-mon"), "cluster and namespaces must stay visible");
  assert(!t0.visibleIds.has("svc-web") && !t0.visibleIds.has("cron-bk"), "namespace children must start hidden");

  // 2. Rollup counts & maintenance exclusion
  const appRoll = t0.rollupByParent.get("ns-app");
  assert(appRoll && appRoll.isCollapsed, "ns-app rollup must report collapsed");
  assert(appRoll.hiddenCount === 4, `expected 4 hidden children on ns-app, got ${appRoll.hiddenCount}`);
  assert(appRoll.errCount === 1, `maintenance err must be excluded (expected errCount=1, got ${appRoll.errCount})`);
  assert(appRoll.warnCount === 1, `expected warnCount=1, got ${appRoll.warnCount}`);
  assert(appRoll.issueCount === 2 && appRoll.worstStatus === "err", "rollup must surface worstStatus=err and issueCount=2");

  // 3. Edge proxy: self-loop dropped, external re-routed, duplicates merged, direct dbId kept
  const selfLoop = t0.proxiedEdges.find((e) => e.sourceId === "ns-app" && e.targetId === "ns-app");
  assert(!selfLoop, "internal edges inside collapsed namespace must not emit self-loops");

  const mountProxy = t0.proxiedEdges.find((e) => e.sourceId === "ns-app" && e.targetId === "nas" && e.type === "mounts");
  assert(mountProxy && mountProxy.isProxied && mountProxy.dbId === null, "hidden child mount must proxy to ns-app with null dbId");

  const mergedDep = t0.proxiedEdges.find((e) => e.sourceId === "ns-app" && e.targetId === "extdb" && e.type === "depends");
  assert(mergedDep && mergedDep.count === 2 && mergedDep.label.includes("×2"), "duplicate proxy edges must merge with ×2 count");

  const direct = t0.proxiedEdges.find((e) => e.sourceId === "cluster" && e.targetId === "host1");
  assert(direct && direct.dbId === "e5" && !direct.isProxied, "direct visible edge must keep its dbId");

  // 4. Auto-reveal + anchor selection
  assert(impl.revealAncestorsOverrides(NODES, "ns-app", {}) === null, "clicking collapsed namespace itself must not auto-expand it");
  const rev = impl.revealAncestorsWithAnchor(NODES, "svc-api", {});
  assert(rev && rev.nextOverrides["ns-app"] === false && rev.anchorId === "ns-app", "selecting hidden child must expand ns-app and anchor on ns-app");

  // 5. Anchor-pinned position stabilization (0px vertical/horizontal jump on toggled parent!)
  const prevPos = new Map([
    ["router", { x: 24, y: 260 }],
    ["host1", { x: 320, y: 340 }],
  ]);
  const rawAfterCollapse = new Map([
    ["router", { x: 24, y: 40 }],
    ["host1", { x: 320, y: 60 }],
  ]);
  const anchored = impl.computeAnchoredPositions(rawAfterCollapse, prevPos, "host1");
  const pinnedHost = anchored.positions.get("host1");
  assert(
    pinnedHost && pinnedHost.x === 320 && pinnedHost.y === 340,
    `toggled anchor node must stay stationary at (320, 340), got (${pinnedHost?.x}, ${pinnedHost?.y})`,
  );

  // 6. Expanded 1-layer namespace boxes: only expanded namespaces get boxes, zero overlap at nodesep=44
  const tExpanded = impl.computeVisibleTopology(NODES, EDGES, { "ns-app": false, "ns-mon": false });
  const positions = new Map([
    ["svc-web", { x: 600, y: 0 }],
    ["svc-api", { x: 600, y: 108 }],
    ["cron-bk", { x: 600, y: 216 }],
    ["svc-maint", { x: 600, y: 324 }],
    ["svc-prom", { x: 600, y: 432 }],
  ]);
  const boxes = impl.computeExpandedNamespaceBoxes({
    NODES,
    visibleIds: tExpanded.visibleIds,
    collapsedSet: tExpanded.collapsedSet,
    positions,
    nodeWidth: 200,
    nodeHeight: 64,
  });
  assert(boxes.length === 2, `expected 2 expanded namespace boxes, got ${boxes.length}`);
  assert(!boxes.some((b) => b.parentId === "cluster" || b.parentId === "router"), "must not draw nested boxes around cluster/router");
  const [bApp, bMon] = boxes.sort((a, b) => a.y - b.y);
  const gap = bMon.y - (bApp.y + bApp.height);
  assert(gap >= 4, `adjacent expanded namespace boxes overlapped or touched (gap=${gap}px)`);
  assert(bApp.y <= -24, `the group label needs room above the first card (got ${-bApp.y}px)`);

  // 7. UI & CSS guards (right-edge outside card + min-width/min-height: 0 override against global 36px button rule)
  if (uiSources) {
    JSON.parse(uiSources.enJson);
    JSON.parse(uiSources.koJson);
    assert(
      uiSources.dorackNodeTsx.includes("dorack-branch-toggle") &&
        uiSources.dorackNodeTsx.includes("nodrag") &&
        !uiSources.dorackNodeTsx.includes("▾"),
      "DorackNode.tsx: must use right-edge dorack-branch-toggle (+N / −) with nodrag and zero vertical accordion arrows",
    );
    const toggleCssBlock = uiSources.globalCss.slice(uiSources.globalCss.indexOf(".dorack-branch-toggle"));
    assert(
      toggleCssBlock.includes("min-width: 0;") &&
        toggleCssBlock.includes("min-height: 0;") &&
        toggleCssBlock.includes("left: calc(100%"),
      "global.css: .dorack-branch-toggle must reset min-width/min-height: 0 and sit outside card right edge",
    );
    assert(
      uiSources.topologyFlowTsx.includes("NamespaceGroupBackdrop") &&
        uiSources.topologyFlowTsx.includes("computeAnchoredPositions"),
      "TopologyFlow.tsx: must wire computeAnchoredPositions and NamespaceGroupBackdrop",
    );
  }
}

const realImpl = {
  isDefaultMapCollapsed,
  isNodeMapCollapsed,
  revealAncestorsOverrides,
  revealAncestorsWithAnchor,
  computeAnchoredPositions,
  computeVisibleTopology,
  computeExpandedNamespaceBoxes,
};

const uiSources = {
  enJson: readFileSync(resolve(root, "web/src/i18n/locales/en/common.json"), "utf8"),
  koJson: readFileSync(resolve(root, "web/src/i18n/locales/ko/common.json"), "utf8"),
  globalCss: readFileSync(resolve(root, "web/src/styles/global.css"), "utf8"),
  dorackNodeTsx: readFileSync(resolve(root, "web/src/features/topology-flow/DorackNode.tsx"), "utf8"),
  topologyFlowTsx: readFileSync(resolve(root, "web/src/features/topology-flow/TopologyFlow.tsx"), "utf8"),
};

if (process.argv.includes("--self-test")) {
  const mutations = [
    {
      name: "k8s_namespace fails to default-collapse",
      fn: () => runSuite({ ...realImpl, isDefaultMapCollapsed: () => false }, uiSources),
    },
    {
      name: "maintenance child leaks into fault rollup",
      fn: () =>
        runSuite(
          {
            ...realImpl,
            computeVisibleTopology: (n, e, o) => {
              const res = computeVisibleTopology(n, e, o);
              const r = res.rollupByParent.get("ns-app");
              if (r) r.errCount += 1;
              return res;
            },
          },
          uiSources,
        ),
    },
    {
      name: "internal collapsed edge leaks as self-loop",
      fn: () =>
        runSuite(
          {
            ...realImpl,
            computeVisibleTopology: (n, e, o) => {
              const res = computeVisibleTopology(n, e, o);
              res.proxiedEdges.push({ id: "loop", dbId: null, sourceId: "ns-app", targetId: "ns-app", type: "depends", isProxied: true, count: 1, label: "depends", underlyingNodeIds: [] });
              return res;
            },
          },
          uiSources,
        ),
    },
    {
      name: "toggled parent jumps upward instead of staying anchored",
      fn: () =>
        runSuite(
          { ...realImpl, computeAnchoredPositions: (raw) => ({ positions: raw, offset: { x: 0, y: 0 } }) },
          uiSources,
        ),
    },
    {
      name: "missing min-height: 0 lets global 36px button rule inflate card",
      fn: () =>
        runSuite(realImpl, {
          ...uiSources,
          globalCss: uiSources.globalCss.replaceAll("min-height: 0;", ""),
        }),
    },
    {
      name: "oversized box padding causes adjacent namespace box overlap",
      fn: () =>
        runSuite(
          {
            ...realImpl,
            computeExpandedNamespaceBoxes: (args) =>
              computeExpandedNamespaceBoxes(args).map((b) => ({ ...b, y: b.y - 20, height: b.height + 40 })),
          },
          uiSources,
        ),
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

runSuite(realImpl, uiSources);
console.log("ok: H1b right-edge branch toggle, anchor pinning, fault rollup, edge proxy, and group boxes verified");
