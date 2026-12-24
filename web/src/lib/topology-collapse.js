// Pure topology map collapse, virtual platform-namespace tier grouping, fault
// roll-up, edge proxy, auto-reveal, anchor-pinned position stabilization, and
// 1-layer soft bounding-box helpers. Kept framework-free so both the React
// Flow surface and plain Node unit tests execute the exact same logic.

export const PLATFORM_GROUP_PREFIX = "__platform__:";

export function isVirtualPlatformGroupId(id) {
  return typeof id === "string" && id.startsWith(PLATFORM_GROUP_PREFIX);
}

export function clusterIdFromVirtualPlatformGroupId(id) {
  if (!isVirtualPlatformGroupId(id)) return null;
  const cid = id.slice(PLATFORM_GROUP_PREFIX.length);
  return cid ? cid : null;
}

export function isVirtualPlatformGroup(node) {
  if (!node) return false;
  const t = node.type ?? node.kind;
  return Boolean(node.isVirtual) || t === "k8s_platform_group" || isVirtualPlatformGroupId(node.id);
}

export function isNamespaceNode(node) {
  if (!node) return false;
  const t = node.type ?? node.kind;
  return t === "k8s_namespace" || t === "ns";
}

// Only explicit values classify a namespace. Preserve unfamiliar labels for display.
export function namespaceLabel(node) {
  const observed = node?.meta?.observed;
  const raw = observed?.k8s?.tier ?? observed?.tier;
  return typeof raw === "string" ? raw.trim().toLowerCase() : "";
}

export function manualNamespaceTier(node) {
  const raw = node?.meta?.manual?.tier;
  const tier = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return tier === "platform" || tier === "workload" ? tier : null;
}

export function effectiveNamespaceTier(node) {
  if (!isNamespaceNode(node)) return null;
  const tier = manualNamespaceTier(node) ?? namespaceLabel(node);
  return tier === "platform" || tier === "workload" ? tier : "unclassified";
}

// Computes the `meta.manual.tier` value to persist when toggling a namespace's
// Platform tier membership from the UI context menu:
//   - observed is NOT "platform": toggle ON -> "platform", toggle OFF -> null (deletes key)
//   - observed IS "platform":     toggle OFF -> "workload" (explicit override), toggle ON -> null
export function nextManualTierForToggle(node) {
  const curEffective = effectiveNamespaceTier(node);
  const observedIsPlatform = namespaceLabel(node) === "platform";

  if (curEffective === "platform") {
    return observedIsPlatform ? "workload" : null;
  }
  return observedIsPlatform ? null : "platform";
}

export function subtreeState(node) {
  if (!node || isVirtualPlatformGroup(node) || node.meta?.maintenance) return null;
  const state = node.currentHealth?.status ?? node.status;
  if (state === "maintenance") return null;
  if (node.currentHealth?.extraFailures?.length) return "err";
  return node.monitored === false ? "unmonitored" : state;
}

// Build a list from the original inventory. A virtual platform folder
// resolves through its cluster and is never sent to a write endpoint.
export function descendantRows(nodes, rootId, platformOnly = false) {
  const root = nodes[rootId];
  if (!root) return [];
  const seen = new Set([rootId]);
  const rows = [];
  const queue = (root.children ?? []).filter(id =>
    !platformOnly || effectiveNamespaceTier(nodes[id]) === "platform");
  for (let index = 0; index < queue.length; ++index) {
    const id = queue[index];
    const node = nodes[id];
    if (!node || seen.has(id)) continue;
    seen.add(id);
    rows.push(node);
    queue.push(...(node.children ?? []));
  }
  return rows;
}

// Synthesizes a map-only virtual platform folder (`__platform__:<clusterId>`)
// under any `k8s_cluster` that owns >= 2 direct child namespaces with
// effective tier `"platform"`. Single platform namespaces stay flat to avoid
// a redundant extra wrapper, and the left sidebar tree keeps reading raw NODES.
export function synthesizePlatformTierMap(rawNodesMap, groupLabel = "Platform") {
  const raw = rawNodesMap || {};
  const mapNodes = {};
  for (const [id, n] of Object.entries(raw)) {
    if (n) mapNodes[id] = n;
  }

  const allNodes = Object.values(mapNodes);
  const childrenByParent = new Map();
  for (const n of allNodes) {
    if (n.parentId && mapNodes[n.parentId]) {
      let arr = childrenByParent.get(n.parentId);
      if (!arr) {
        arr = [];
        childrenByParent.set(n.parentId, arr);
      }
      arr.push(n);
    }
  }

  // A synthetic folder never contributes a second incident.
  function worstSubtreeStatus(seedIds) {
    let hasErr = false;
    let hasWarn = false;
    let hasOk = false;
    const queue = [...seedIds];
    const seen = new Set(seedIds);
    while (queue.length > 0) {
      const id = queue.shift();
      const node = mapNodes[id];
      if (!node) continue;
      const state = subtreeState(node);
      if (state === "err") hasErr = true;
      else if (state === "warn") hasWarn = true;
      else if (state === "ok") hasOk = true;
      const kids = childrenByParent.get(id);
      if (kids) {
        for (const k of kids) {
          if (!seen.has(k.id)) {
            seen.add(k.id);
            queue.push(k.id);
          }
        }
      }
    }
    if (hasErr) return "err";
    if (hasWarn) return "warn";
    if (hasOk) return "ok";
    return "unknown";
  }

  const virtualGroupIds = new Set();

  for (const cluster of allNodes) {
    const cType = cluster.type ?? cluster.kind;
    if (cType !== "k8s_cluster") continue;
    const directKids = childrenByParent.get(cluster.id) || [];
    const platformNs = directKids.filter((c) => effectiveNamespaceTier(c) === "platform");
    if (platformNs.length < 2) continue;

    const gid = `${PLATFORM_GROUP_PREFIX}${cluster.id}`;
    if (mapNodes[gid]) continue;

    let maxSiblingOrder = -Infinity;
    for (const c of directKids) {
      const idx = c?.meta?.orderIdx;
      if (typeof idx === "number" && Number.isFinite(idx) && idx > maxSiblingOrder) {
        maxSiblingOrder = idx;
      }
    }
    const groupOrderIdx = Number.isFinite(maxSiblingOrder) ? maxSiblingOrder + 1000 : 900_000;
    const anyMonitored = platformNs.some((ns) => Boolean(ns.monitored));
    const status = worstSubtreeStatus(platformNs.map((ns) => ns.id));

    mapNodes[gid] = {
      id: gid,
      type: "k8s_platform_group",
      kind: "k8s_platform_group",
      parentId: cluster.id,
      name: groupLabel || "Platform",
      status,
      monitored: anyMonitored,
      isVirtual: true,
      clusterId: cluster.id,
      tags: [],
      meta: { isVirtual: true, orderIdx: groupOrderIdx },
    };
    virtualGroupIds.add(gid);

    for (const ns of platformNs) {
      mapNodes[ns.id] = {
        ...ns,
        parentId: gid,
      };
    }
  }

  return { mapNodes, virtualGroupIds };
}

export function isDefaultMapCollapsed(node) {
  if (!node) return false;
  return isNamespaceNode(node) || isVirtualPlatformGroup(node);
}

export function isNodeMapCollapsed(node, hasChildren, overrides) {
  if (!node || !hasChildren) return false;
  if (overrides && typeof overrides[node.id] === "boolean") {
    return overrides[node.id];
  }
  return isDefaultMapCollapsed(node);
}

// Walks up `targetId`'s strict ancestors (`parentId` chain, excluding
// `targetId` itself). If any ancestor is currently collapsed, returns
// `{ nextOverrides, anchorId }` (where `anchorId` is the highest newly-opened
// ancestor that was already visible on screen, so expanding doesn't jump the
// map); otherwise returns `null`.
export function revealAncestorsWithAnchor(nodesMap, targetId, overrides) {
  if (!targetId || !nodesMap || !nodesMap[targetId]) return null;

  const hasChildrenSet = new Set();
  for (const n of Object.values(nodesMap)) {
    if (n && n.parentId && nodesMap[n.parentId]) {
      hasChildrenSet.add(n.parentId);
    }
  }

  let changed = false;
  let highestOpened = null;
  const next = { ...(overrides || {}) };
  const visited = new Set([targetId]);
  let cur = nodesMap[targetId];

  while (cur && cur.parentId && nodesMap[cur.parentId]) {
    const pid = cur.parentId;
    if (visited.has(pid)) break;
    visited.add(pid);
    const parentNode = nodesMap[pid];
    if (isNodeMapCollapsed(parentNode, hasChildrenSet.has(pid), next)) {
      next[pid] = false;
      highestOpened = pid;
      changed = true;
    }
    cur = parentNode;
  }

  return changed ? { nextOverrides: next, anchorId: highestOpened } : null;
}

export function revealAncestorsOverrides(nodesMap, targetId, overrides) {
  const res = revealAncestorsWithAnchor(nodesMap, targetId, overrides);
  return res ? res.nextOverrides : null;
}

// Stabilizes dagre's fresh (0,0)-origin coordinates so folding/unfolding a
// parent keeps that clicked `anchorId` stationary at its previous (x, y) flow
// coordinate instead of yanking the entire tree up or down.
export function computeAnchoredPositions(
  rawDagrePos,
  prevPositions,
  anchorId,
  fallbackOffset = { x: 0, y: 0 },
) {
  let offset = fallbackOffset || { x: 0, y: 0 };

  if (
    anchorId &&
    prevPositions &&
    prevPositions.has(anchorId) &&
    rawDagrePos.has(anchorId)
  ) {
    const prev = prevPositions.get(anchorId);
    const raw = rawDagrePos.get(anchorId);
    offset = {
      x: prev.x - raw.x,
      y: prev.y - raw.y,
    };
  }

  const stabilized = new Map();
  for (const [id, p] of rawDagrePos.entries()) {
    stabilized.set(id, {
      x: p.x + offset.x,
      y: p.y + offset.y,
    });
  }
  return { positions: stabilized, offset };
}

export function computeVisibleTopology(nodesMap, rawEdges, overrides) {
  const NODES = nodesMap || {};
  const EDGES = Array.isArray(rawEdges) ? rawEdges : [];
  const allNodes = Object.values(NODES).filter(Boolean);

  const childrenByParent = new Map();
  for (const n of allNodes) {
    if (n.parentId && NODES[n.parentId]) {
      let arr = childrenByParent.get(n.parentId);
      if (!arr) {
        arr = [];
        childrenByParent.set(n.parentId, arr);
      }
      arr.push(n.id);
    }
  }

  const collapsedSet = new Set();
  for (const n of allNodes) {
    const hasChildren = (childrenByParent.get(n.id)?.length ?? 0) > 0;
    if (isNodeMapCollapsed(n, hasChildren, overrides)) {
      collapsedSet.add(n.id);
    }
  }

  // A node is visible iff no strict ancestor on its parentId chain is in
  // collapsedSet. Cycle-guarded so malformed parent rings cannot hang.
  const visibleIds = new Set();
  for (const n of allNodes) {
    let hidden = false;
    const seen = new Set([n.id]);
    let cur = n;
    while (cur && cur.parentId && NODES[cur.parentId]) {
      const pid = cur.parentId;
      if (seen.has(pid)) break;
      seen.add(pid);
      if (collapsedSet.has(pid)) {
        hidden = true;
        break;
      }
      cur = NODES[pid];
    }
    if (!hidden) visibleIds.add(n.id);
  }

  // Roll up hidden descendant counts and non-maintenance warn/err signals for
  // every parent that owns children.
  const rollupByParent = new Map();
  for (const [pid, directKids] of childrenByParent.entries()) {
    const parentNode = NODES[pid];
    const descendants = [];
    const queue = [...directKids];
    const seen = new Set([pid, ...directKids]);
    while (queue.length > 0) {
      const cid = queue.shift();
      descendants.push(cid);
      const grand = childrenByParent.get(cid);
      if (grand) {
        for (const gid of grand) {
          if (!seen.has(gid)) {
            seen.add(gid);
            queue.push(gid);
          }
        }
      }
    }

    let hiddenCount = 0;
    let errCount = 0;
    let warnCount = 0;
    for (const did of descendants) {
      if (!visibleIds.has(did) && !isVirtualPlatformGroup(NODES[did])) {
        hiddenCount++;
        const state = subtreeState(NODES[did]);
        if (state === "err") errCount++;
        else if (state === "warn") warnCount++;
      }
    }

    const issueCount = errCount + warnCount;
    const worstStatus = errCount > 0 ? "err" : warnCount > 0 ? "warn" : null;
    // On a virtual platform tier folder, "+N" counts the grouped platform
    // namespaces that unfold on click (`directKids.length`), while fault dots
    // still surface warnings/errors from deep services/cronjobs inside them.
    const badgeCount = isVirtualPlatformGroup(parentNode) ? directKids.length : hiddenCount;
    rollupByParent.set(pid, {
      hasChildren: true,
      isCollapsed: collapsedSet.has(pid),
      directCount: directKids.length,
      totalDescendants: descendants.filter(id => !isVirtualPlatformGroup(NODES[id])).length,
      hiddenCount,
      badgeCount,
      errCount,
      warnCount,
      issueCount,
      worstStatus,
    });
  }

  // Maps any node id to itself (if visible) or its deepest visible ancestor.
  function visibleRepresentative(id) {
    if (!id || !NODES[id]) return null;
    if (visibleIds.has(id)) return id;
    const seen = new Set([id]);
    let cur = NODES[id];
    let candidate = null;
    while (cur && cur.parentId && NODES[cur.parentId]) {
      const pid = cur.parentId;
      if (seen.has(pid)) break;
      seen.add(pid);
      if (visibleIds.has(pid)) {
        candidate = pid;
        break;
      }
      cur = NODES[pid];
    }
    return candidate;
  }

  // Re-route external relationship edges touching hidden descendants to their
  // visible parent card, drop internal self-loops, and merge duplicates of the
  // same (visSource, visTarget, type).
  const groupedEdges = new Map();
  for (const e of EDGES) {
    if (!e || e.type === "contains") continue;
    if (!NODES[e.sourceId] || !NODES[e.targetId]) continue;
    const visSource = visibleRepresentative(e.sourceId);
    const visTarget = visibleRepresentative(e.targetId);
    if (!visSource || !visTarget || visSource === visTarget) continue;

    const key = `${visSource}\u0000${visTarget}\u0000${e.type}`;
    const isProxied = visSource !== e.sourceId || visTarget !== e.targetId;
    let entry = groupedEdges.get(key);
    if (!entry) {
      entry = {
        sourceId: visSource,
        targetId: visTarget,
        type: e.type,
        isProxied: false,
        rawEdges: [],
        viaNames: [],
      };
      groupedEdges.set(key, entry);
    }
    if (isProxied) {
      entry.isProxied = true;
      if (visSource !== e.sourceId && NODES[e.sourceId]?.name) {
        entry.viaNames.push(NODES[e.sourceId].name);
      }
      if (visTarget !== e.targetId && NODES[e.targetId]?.name) {
        entry.viaNames.push(NODES[e.targetId].name);
      }
    }
    entry.rawEdges.push(e);
  }

  const proxiedEdges = [];
  for (const g of groupedEdges.values()) {
    const singleDirect = g.rawEdges.length === 1 && !g.isProxied;
    const uniqueVia = [...new Set(g.viaNames)];
    let label = g.type;
    if (g.rawEdges.length > 1) {
      label = `${g.type} ×${g.rawEdges.length}`;
    } else if (g.isProxied && uniqueVia.length > 0) {
      label = `${g.type} (${uniqueVia[0]})`;
    }
    proxiedEdges.push({
      id: singleDirect ? `db-${g.rawEdges[0].id}` : `proxy-${g.sourceId}-${g.targetId}-${g.type}`,
      dbId: singleDirect ? g.rawEdges[0].id : null,
      sourceId: g.sourceId,
      targetId: g.targetId,
      type: g.type,
      isProxied: g.isProxied,
      count: g.rawEdges.length,
      label,
      underlyingNodeIds: g.rawEdges.flatMap((re) => [re.sourceId, re.targetId]),
    });
  }

  return {
    childrenByParent,
    collapsedSet,
    visibleIds,
    rollupByParent,
    proxiedEdges,
    visibleRepresentative,
  };
}

// `controlSpace(id)` is the width of the controls drawn to the right of a card.
// Computes non-overlapping soft 1-layer bounding boxes around:
//   - direct visible child namespaces of an expanded `k8s_platform_group` (`TIER · Platform`)
//   - visible descendants of an expanded `k8s_namespace` / `ns` (`NS · <name>`)
// Virtual platform groups intentionally bound only their direct namespace
// column (not grandchildren) so expanding a child platform namespace places
// `TIER · Platform` and `NS · <child>` side-by-side without nested double boxes.
export function computeExpandedNamespaceBoxes({
  NODES,
  visibleIds,
  collapsedSet,
  positions,
  controlSpace = () => 0,
  nodeWidth = 200,
  nodeHeight = 64,
}) {
  if (!NODES || !visibleIds || !positions) return [];
  const childrenByParent = new Map();
  for (const n of Object.values(NODES)) {
    if (n && n.parentId && NODES[n.parentId]) {
      let arr = childrenByParent.get(n.parentId);
      if (!arr) {
        arr = [];
        childrenByParent.set(n.parentId, arr);
      }
      arr.push(n.id);
    }
  }

  const boxes = [];
  for (const n of Object.values(NODES)) {
    if (!n || !isDefaultMapCollapsed(n)) continue;
    if (!visibleIds.has(n.id)) continue;
    if (collapsedSet && collapsedSet.has(n.id)) continue;

    const direct = childrenByParent.get(n.id);
    if (!direct || direct.length === 0) continue;

    const isTierGroup = isVirtualPlatformGroup(n);
    const visCoords = [];

    if (isTierGroup) {
      for (const cid of direct) {
        if (visibleIds.has(cid)) {
          const pos = positions.get(cid);
          if (pos) visCoords.push({ ...pos, extra: controlSpace(cid) });
        }
      }
    } else {
      const queue = [...direct];
      const seen = new Set([n.id, ...direct]);
      while (queue.length > 0) {
        const cid = queue.shift();
        if (visibleIds.has(cid)) {
          const pos = positions.get(cid);
          if (pos) visCoords.push({ ...pos, extra: controlSpace(cid) });
          const grand = childrenByParent.get(cid);
          if (grand) {
            for (const gid of grand) {
              if (!seen.has(gid)) {
                seen.add(gid);
                queue.push(gid);
              }
            }
          }
        }
      }
    }

    if (visCoords.length === 0) continue;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of visCoords) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      maxX = Math.max(maxX, p.x + nodeWidth + p.extra);
      if (p.y + nodeHeight > maxY) maxY = p.y + nodeHeight;
    }

    const padLeft = 12;
    const padRight = 12;
    // The label takes the top 18px. The rest keeps it off the first card.
    const padTop = 24;
    const padBottom = 10;

    boxes.push({
      parentId: n.id,
      label: n.name || n.id,
      kindLabel: isTierGroup ? "TIER" : "NS",
      isTierGroup,
      count: visCoords.length,
      x: minX - padLeft,
      y: minY - padTop,
      width: maxX - minX + padLeft + padRight,
      height: maxY - minY + padTop + padBottom,
    });
  }

  return boxes;
}
