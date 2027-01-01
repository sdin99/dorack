// Which failure explains the others, and what a node takes down with it.
// Pure, and shared with the web app: import nothing that needs Node.js.
//
// The map already says what stands on what: the parent, `runs_on`, `depends`
// and `mounts`. `routes` does not count. A proxy and what is behind it often
// fail one without the other.

import { dockerDown, isContainerProbe } from "../agents/policy.js";

type Check = { status: string; validForMs?: number };
export type LabNode = {
  id: string; uid?: string; parentId?: string | null; meta?: Record<string, unknown>;
  currentHealth?: { primary: string | null; checks: Record<string, Check> };
};
export type LabEdge = { id: string; sourceId: string; targetId: string; type: string };
type Nodes = Record<string, LabNode>;
// How siblings are listed. The inventory comes in no lasting order.
type Order = (a: LabNode, b: LabNode) => number;
const byId: Order = (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** One failing check. `since` is when it began to fail, in milliseconds. */
export type Failure = { nodeId: string; checkKey: string; since: number };
/** `cause` has no `row` when no check watches it: Docker on a host. */
export type Outage<F extends Failure> = { cause: Failure & { row?: F }; others: F[] };

// A cause and what it takes down are not noticed at the same moment. Further
// apart than this, or than a result of theirs lasts, they are two failures: a
// host that has failed for weeks must not hide what breaks on it today.
const APART_MS = 10 * 60_000;

const keyOf = (nodeId: string, checkKey: string) => nodeId + "\n" + checkKey;

// What has to work for something else: a node, and the checks that can tell.
// `programs`: any program on the node may be what it uses.
type Need = { nodeId: string; checks: string[]; programs?: true };

function index(nodes: Nodes, edges: LabEdge[]) {
  const from = new Map<string, LabEdge[]>(), holders = new Map<string, string[]>();
  for (const edge of edges) {
    if (!nodes[edge.sourceId] || !nodes[edge.targetId]) continue;
    if (edge.type === "contains") holders.set(edge.targetId, [...(holders.get(edge.targetId) ?? []), edge.sourceId]);
    else if (["runs_on", "depends", "mounts"].includes(edge.type)) from.set(edge.sourceId, [...(from.get(edge.sourceId) ?? []), edge]);
  }
  return { from, holdersOf: (id: string) => {
    const parent = nodes[id].parentId;
    return [...new Set([...(parent && nodes[parent] ? [parent] : []), ...(holders.get(id) ?? [])])];
  } };
}

export function findOutages<F extends Failure>(nodes: Nodes, edges: LabEdge[], failures: F[], order = byId): Outage<F>[] {
  const { from, holdersOf } = index(nodes, edges);
  const checks = (id: string) => nodes[id].currentHealth?.checks ?? {};
  // The check of the node itself, or else the one that stands for it.
  const base = (id: string) => "infra" in checks(id) ? "infra" : nodes[id].currentHealth?.primary ?? null;
  const itself = (id: string): Need => ({ nodeId: id, checks: base(id) ? [base(id)!] : [] });

  const failing = new Map<string, Failure & { row?: F }>();
  for (const row of failures) if (nodes[row.nodeId]) {
    failing.set(keyOf(row.nodeId, row.checkKey), { nodeId: row.nodeId, checkKey: row.checkKey, since: row.since, row });
  }
  // Docker has stopped on a host that still answers. All of its containers say
  // so, and nothing else does.
  const hosts = new Map(Object.values(nodes).map(node => [node.uid, node.id]));
  const docker = new Map<string, Need>();
  for (const [key, { nodeId, checkKey, since }] of [...failing]) {
    const meta = nodes[nodeId].meta, probe = meta?.probe;
    if (checkKey !== "infra" || !isContainerProbe(probe)) continue;
    const reading = (meta?.observed as { health?: { message?: string } } | undefined)?.health;
    const host = hosts.get(probe.hostUid);
    if (!host || reading?.message !== dockerDown.message) continue;
    const at = keyOf(host, "docker"), known = failing.get(at);
    if (!known) failing.set(at, { nodeId: host, checkKey: "docker", since });
    else if (!known.row) known.since = Math.min(known.since, since);
    docker.set(key, { nodeId: host, checks: ["docker"] });
  }
  const failingOn = new Map<string, Failure[]>();
  for (const hit of failing.values()) {
    const list = failingOn.get(hit.nodeId);
    if (list) list.push(hit); else failingOn.set(hit.nodeId, [hit]);
  }

  // What the source uses: the programs the connection names, or the node.
  const used = ({ id, targetId, type }: LabEdge): Need[] => {
    const settings = (nodes[targetId].meta?.softwareSettings ?? {}) as Record<string, { edgeIds?: string[] } | null>;
    const programs = Object.keys(settings).filter(key => settings[key]?.edgeIds?.includes(id) && checks(targetId)[key]);
    if (programs.length) return programs.map(key => ({ nodeId: targetId, checks: [key] }));
    const primary = nodes[targetId].currentHealth?.primary;
    // Few people name the program. A database that stops on a machine that
    // answers is still why its services fail. A mount uses the storage, not
    // whatever else runs there.
    return [{ nodeId: targetId, checks: [...new Set([...itself(targetId).checks, ...(primary ? [primary] : [])])],
      ...(type === "depends" && { programs: true }) }];
  };
  // Closest first. A program needs its own node, and that needs what holds it.
  const needs = (nodeId: string, checkKey: string): Need[] => {
    const own = base(nodeId), stopped = docker.get(keyOf(nodeId, checkKey)), out = from.get(nodeId) ?? [];
    return [
      ...(stopped ? [stopped] : []),
      ...(own && own !== checkKey ? [itself(nodeId)] : [
        ...holdersOf(nodeId), ...out.filter(edge => edge.type === "runs_on").map(edge => edge.targetId),
      ].map(itself)),
      ...out.filter(edge => edge.type !== "runs_on").flatMap(used),
    ];
  };

  const together = (cause: Failure, hit: Failure) => {
    const { nodeId, checkKey } = cause.since > hit.since ? cause : hit;
    return Math.abs(cause.since - hit.since) <= Math.max(APART_MS, checks(nodeId)[checkKey]?.validForMs ?? 0);
  };

  // Follow what is failing too. Something just seen working ends the search.
  // Something nobody watches does not.
  const above = (hit: Failure, seen: Set<string>): Failure | null =>
    climb(needs(hit.nodeId, hit.checkKey), hit, seen.add("hit\n" + keyOf(hit.nodeId, hit.checkKey)));
  function climb(list: Need[], hit: Failure, seen: Set<string>): Failure | null {
    for (const { nodeId, checks: keys, programs } of list) {
      const id = keyOf(nodeId, keys.join("\n") + (programs ? "\n*" : ""));
      if (seen.has(id)) continue;
      seen.add(id);
      const found = keys.map(key => failing.get(keyOf(nodeId, key))).find(Boolean);
      if (found) {
        if (seen.has("hit\n" + keyOf(found.nodeId, found.checkKey)) || !together(found, hit)) continue;
        return above(found, seen) ?? found;
      }
      const [program] = programs ? (failingOn.get(nodeId) ?? [])
        .filter(it => !seen.has("hit\n" + keyOf(it.nodeId, it.checkKey)) && together(it, hit))
        .sort((a, b) => a.since - b.since || (a.checkKey < b.checkKey ? -1 : 1)) : [];
      if (program) return above(program, seen) ?? program;
      if (keys.some(key => ["ok", "warn"].includes(checks(nodeId)[key]?.status))) continue;
      const higher = climb(needs(nodeId, keys[0] ?? "infra"), hit, seen);
      if (higher) return higher;
    }
    return null;
  }
  const causes = new Map<string, string>();
  for (const [key, hit] of failing) {
    const cause = above(hit, new Set());
    if (cause) causes.set(key, keyOf(cause.nodeId, cause.checkKey));
  }
  // Two that need each other explain each other. The first to fail is the cause.
  const rootOf = (key: string) => {
    const path: string[] = [];
    for (let at: string | undefined = key; at; at = causes.get(at)) {
      const met = path.indexOf(at);
      if (met >= 0) return path.slice(met).sort((a, b) => failing.get(a)!.since - failing.get(b)!.since || (a < b ? -1 : 1))[0];
      path.push(at);
    }
    return path[path.length - 1];
  };

  const outages = new Map<string, Outage<F>>();
  for (const [key, { row }] of failing) {
    const root = rootOf(key);
    if (!outages.has(root)) outages.set(root, { cause: failing.get(root)!, others: [] });
    if (root !== key && row) outages.get(root)!.others.push(row);
  }
  for (const { cause, others } of outages.values()) if (others.length > 1) {
    const place = new Map(affectedBy(nodes, edges, cause.nodeId, order).map((row, i) => [row.id, i]));
    const at = (row: F) => row.nodeId === cause.nodeId ? -1 : place.get(row.nodeId) ?? place.size;
    others.sort((a, b) => at(a) - at(b) || order(nodes[a.nodeId], nodes[b.nodeId])
      || Number(b.checkKey === "infra") - Number(a.checkKey === "infra") || (a.checkKey < b.checkKey ? -1 : 1));
  }
  return [...outages.values()];
}

export type Affected = {
  id: string;
  /** The node it needs, and how. */
  via: string; how: "child" | "runs_on" | "depends" | "mounts";
  /** It has other places to run, and they are not affected. */
  places?: { lost: number; all: number };
};

/** What may stop working when a node stops, each one below what it needs. */
export function affectedBy(nodes: Nodes, edges: LabEdge[], id: string, order = byId): Affected[] {
  const { holdersOf } = index(nodes, edges);
  const needed = new Map<string, Affected[]>(), places = new Map<string, Set<string>>();
  const add = (row: Affected) => needed.set(row.via, [...(needed.get(row.via) ?? []), row]);
  for (const node of Object.keys(nodes)) for (const via of holdersOf(node)) add({ id: node, via, how: "child" });
  for (const { sourceId, targetId, type } of edges) {
    if (!nodes[sourceId] || !nodes[targetId] || !["runs_on", "depends", "mounts"].includes(type)) continue;
    add({ id: sourceId, via: targetId, how: type as Affected["how"] });
    if (type === "runs_on") places.set(sourceId, (places.get(sourceId) ?? new Set()).add(targetId));
  }
  for (const rows of needed.values()) rows.sort((a, b) =>
    Number(b.how === "child") - Number(a.how === "child") || order(nodes[a.id], nodes[b.id]));

  const found = new Map<string, Affected>(), stops = new Set([id]), queue = [id];
  for (let at = 0; at < queue.length; at++) for (const row of needed.get(queue[at]) ?? []) {
    if (stops.has(row.id)) continue;
    const all = places.get(row.id);
    if (row.how === "runs_on" && all!.size > 1) {
      // A cluster outlives one of its machines, so what runs on it does too.
      const lost = [...all!].filter(place => stops.has(place)).length;
      if (lost < all!.size) {
        found.set(row.id, { ...(found.get(row.id) ?? row), places: { lost, all: all!.size } });
        continue;
      }
    }
    const before = found.get(row.id);
    found.set(row.id, before && row.how === "runs_on" ? { ...before, places: undefined } : row);
    stops.add(row.id);
    queue.push(row.id);
  }

  const below = new Map<string, Affected[]>();
  for (const row of found.values()) below.set(row.via, [...(below.get(row.via) ?? []), row]);
  const list: Affected[] = [];
  const walk = (via: string) => { for (const row of below.get(via) ?? []) { list.push(row); walk(row.id); } };
  walk(id);
  return list;
}
