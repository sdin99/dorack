// Pure topology map collapse, fault roll-up, edge proxy, auto-reveal,
// anchor-pinned position stabilization, and expanded-namespace bounding-box
// helpers. Kept framework-free so both the React Flow surface and plain Node
// unit tests execute the exact same logic.

export function isDefaultMapCollapsed(node) {
  if (!node) return false;
  const t = node.type ?? node.kind;
  return t === "k8s_namespace" || t === "ns";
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
      if (!visibleIds.has(did)) {
        hiddenCount++;
        const dn = NODES[did];
        if (dn && !dn.meta?.maintenance) {
          if (dn.status === "err") errCount++;
          else if (dn.status === "warn") warnCount++;
        }
      }
    }

    const issueCount = errCount + warnCount;
    const worstStatus = errCount > 0 ? "err" : warnCount > 0 ? "warn" : null;
    rollupByParent.set(pid, {
      hasChildren: true,
      isCollapsed: collapsedSet.has(pid),
      directCount: directKids.length,
      totalDescendants: descendants.length,
      hiddenCount,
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

// Computes non-overlapping soft 1-layer bounding boxes around visible
// descendants of expanded namespaces (`k8s_namespace` / `ns`).
export function computeExpandedNamespaceBoxes({
  NODES,
  visibleIds,
  collapsedSet,
  positions,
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

    const visDesc = [];
    const queue = [...direct];
    const seen = new Set([n.id, ...direct]);
    while (queue.length > 0) {
      const cid = queue.shift();
      if (visibleIds.has(cid)) {
        const pos = positions.get(cid);
        if (pos) visDesc.push(pos);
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

    if (visDesc.length === 0) continue;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of visDesc) {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x + nodeWidth > maxX) maxX = p.x + nodeWidth;
      if (p.y + nodeHeight > maxY) maxY = p.y + nodeHeight;
    }

    const padX = 12;
    const padTop = 18;
    const padBottom = 10;

    boxes.push({
      parentId: n.id,
      label: n.name || n.id,
      count: visDesc.length,
      x: minX - padX,
      y: minY - padTop,
      width: maxX - minX + padX * 2,
      height: maxY - minY + padTop + padBottom,
    });
  }

  return boxes;
}
