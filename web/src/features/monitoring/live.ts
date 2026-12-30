// What the live page is made of: which nodes are servers, in which order, which
// of them match, and what is worth a look. Pure, so it can be tested without a
// browser: node scripts/test-monitoring-page.mjs
import type { HighValue, Job, LiveNow, LiveValues } from "@/lib/data-source/api";
import { hasUsage } from "../../../../api/src/agents/policy.ts";
import { siblingSort } from "../../lib/sort.ts";

/** Up to here the page opens with the table, beyond it with tiles. Only until somebody chooses. */
export const FEW = 20;
/** From here on a value has the colour of a warning. */
export const HIGH = 90;
export const METRICS = ["cpu", "mem", "disk"] as const;
export type Metric = typeof METRICS[number];

export interface LabNode {
  id: string; uid: string; name: string; type: string; parentId?: string | null; tags?: string[];
  meta: Record<string, any>; currentHealth?: { primary: string | null; checks: Record<string, { status: string }> };
}
export type Nodes = Record<string, LabNode>;
export interface Server {
  uid: string; id: string; name: string; node: LabNode; tags: string[];
  /** How many servers it is inside of. */
  depth: number;
  /** The outermost machine it runs on. */
  host: string | null;
  state: "ok" | "silent" | "maintenance" | "waiting";
  live?: LiveValues; silent?: { since: number; cause: "host" | "agent" | null };
}

// Below each other, as in the inventory.
function walk(nodes: Nodes, visit: (node: LabNode, above: LabNode[]) => void) {
  const below = new Map<string | null, LabNode[]>();
  for (const node of Object.values(nodes)) {
    const parent = node.parentId && nodes[node.parentId] ? node.parentId : null;
    if (!below.has(parent)) below.set(parent, []);
    below.get(parent)!.push(node);
  }
  const go = (parent: string | null, above: LabNode[]) => {
    for (const node of (below.get(parent) ?? []).sort(siblingSort)) {
      visit(node, above);
      go(node.id, [...above, node]);
    }
  };
  go(null, []);
}

/** The servers whose usage is collected, and the machines where nothing is. */
export function serversOf(nodes: Nodes, now: LiveNow | undefined, isMachine: (node: LabNode) => boolean) {
  const servers: Server[] = [], without: LabNode[] = [];
  walk(nodes, (node, above) => {
    if (!hasUsage(node.meta?.probe)) {
      if (isMachine(node)) without.push(node);
      return;
    }
    const said = now?.servers[node.uid], silent = said && "silent" in said ? said.silent : undefined;
    const live = said && !("silent" in said) ? said : undefined;
    servers.push({ uid: node.uid, id: node.id, name: node.name, node, tags: node.tags ?? [], live, silent,
      depth: above.filter(one => hasUsage(one.meta?.probe)).length,
      host: above.find(one => isMachine(one) || hasUsage(one.meta?.probe))?.id ?? null,
      state: node.meta?.maintenance ? "maintenance" : silent ? "silent" : live ? "ok" : "waiting" });
  });
  return { servers, without };
}

export const valueOf = (server: Server, metric: Metric) => server.live?.[metric] ?? null;
/** The highest first. Those without a value come last. */
export const byValue = (servers: Server[], metric: Metric) => [...servers].sort((a, b) => (valueOf(b, metric) ?? -1) - (valueOf(a, metric) ?? -1));

/** Keeps the rows where they were, and puts new ones at the end. */
export function heldOrder<T extends { uid: string }>(rows: T[], before: string[]) {
  const place = new Map(before.map((uid, i) => [uid, i]));
  return [...rows].sort((a, b) => (place.get(a.uid) ?? Infinity) - (place.get(b.uid) ?? Infinity) || 0);
}

const FIELDS: Record<string, Metric> = { cpu: "cpu", mem: "mem", memory: "mem", ram: "mem", disk: "disk" };
export type Term = { metric: Metric; than: string; value: number } | { tag: string } | { text: string };
/** "db", "#prod", "memory>80". The names of the values can be those of the reader's language. */
export function termsOf(query: string, names: Record<string, Metric> = {}): Term[] {
  const fields = new Map(Object.entries({ ...FIELDS, ...names }).map(([name, metric]) => [name.toLowerCase(), metric]));
  return query.toLowerCase().replace(/\s*(>=|<=|≥|≤|[<>=])\s*/g, "$1").split(/\s+/).filter(Boolean).flatMap((word): Term[] => {
    const [, name, than, value] = word.match(/^([^<>=≥≤]+)(>=|<=|≥|≤|[<>=])(\d+(?:\.\d+)?)%?$/) ?? [], metric = fields.get(name);
    if (metric) return [{ metric, than: { "≥": ">=", "≤": "<=" }[than] ?? than, value: Number(value) }];
    // While somebody is still typing "memory>", nothing should disappear.
    if (/^[^<>=≥≤]+(>=|<=|≥|≤|[<>=])$/.test(word) && fields.has(word.replace(/[<>=≥≤]+$/, ""))) return [];
    if (word[0] === "#") return word.length > 1 ? [{ tag: word.slice(1) }] : [];
    return [{ text: word }];
  });
}
export function matches(server: Server, terms: Term[], nameOf: (id: string) => string | undefined = () => undefined) {
  return terms.every(term => {
    if ("tag" in term) return server.tags.some(tag => tag.toLowerCase().startsWith(term.tag));
    if ("text" in term) return [server.name, server.id, server.host && nameOf(server.host)].some(name => name?.toLowerCase().includes(term.text));
    const value = valueOf(server, term.metric);
    if (value === null) return false;
    return { ">": value > term.value, ">=": value >= term.value, "<": value < term.value, "<=": value <= term.value, "=": Math.round(value) === term.value }[term.than];
  });
}

export interface Group { key: string; name: string; host?: Server; node?: LabNode; items: Server[]; rest?: boolean; wide?: boolean }
/** A tag like env:prod can stand on nearly everything. */
const WIDE = 20;
/** Under the machine they run on, or under each of their tags. Whatever is alone comes last, together. */
export function groupsOf(shown: Server[], all: Server[], nodes: Nodes, by: "host" | "tag"): Group[] {
  const groups = new Map<string, Group>(), rest: Server[] = [];
  const add = (key: string, make: () => Group, server?: Server) => {
    if (!groups.has(key)) groups.set(key, make());
    if (server) groups.get(key)!.items.push(server);
  };
  if (by === "tag") {
    for (const server of shown) {
      if (!server.tags.length) rest.push(server);
      for (const tag of server.tags) add(tag, () => ({ key: tag, name: "#" + tag, items: [] }), server);
    }
    const wide = (group: Group) => group.items.length > WIDE;
    return [...[...groups.values()].sort((a, b) => Number(wide(a)) - Number(wide(b)) || a.name.localeCompare(b.name)).map(group => wide(group) ? { ...group, wide: true } : group), ...(rest.length ? [{ key: "", name: "", items: rest, rest: true }] : [])];
  }
  const holds = new Set(all.map(server => server.host).filter(Boolean)), known = new Map(all.map(server => [server.id, server]));
  for (const server of shown) {
    const host = server.host ?? (holds.has(server.id) ? server.id : null);
    if (!host) rest.push(server);
    else add(host, () => ({ key: host, name: nodes[host]?.name ?? host, host: known.get(host), node: nodes[host], items: [] }), host === server.id ? undefined : server);
  }
  return [...groups.values(), ...(rest.length ? [{ key: "", name: "", items: rest, rest: true }] : [])];
}

export interface Attention {
  key: string; nodeId: string; name: string; tone: "err" | "warn"; since: number | null;
  what: "lost" | "stopped" | "quit" | "failed" | "jobFailed" | "jobMissed" | Extract<HighValue["what"], string>;
  /** The program whose check failed. */
  checkKey?: string; value?: number; message?: string;
  /** All that are worth a look on this server, the fullest first. */
  disks?: Pick<HighValue, "name" | "value" | "left" | "fullAt">[];
  others: { nodeId: string; checkKey: string }[];
  job?: Job;
}
type Outage = { cause: { nodeId: string; checkKey: string; since: number; row?: unknown }; others: { nodeId: string; checkKey: string }[] };
/** What is worth a look, one line for each cause and one for all disks of a server. A busy processor is not: it may just be at work. */
export function attentionOf(servers: Server[], outages: Outage[], high: HighValue[], nodes: Nodes): Attention[] {
  const known = new Map(servers.map(server => [server.id, server])), byUid = new Map(servers.map(server => [server.uid, server]));
  const found: Attention[] = [], told = new Set<string>();
  const lost = (server: Server, since: number, others: Attention["others"]) => found.push({ key: server.id, nodeId: server.id, name: server.name, tone: "err", since, others,
    what: server.silent!.cause === "host" ? "stopped" : server.silent!.cause === "agent" ? "quit" : "lost" });
  for (const { cause, others } of outages) {
    const server = known.get(cause.nodeId), node = nodes[cause.nodeId];
    if (!node) continue;
    for (const one of [cause, ...others]) if (one.checkKey === "infra") told.add(one.nodeId);
    const kept = others.map(({ nodeId, checkKey }) => ({ nodeId, checkKey }));
    if (server?.silent && cause.checkKey === "infra") { lost(server, server.silent.since, kept); continue; }
    const observed = node.meta?.observed, reading = cause.checkKey === "infra" ? observed?.health : observed?.software?.[cause.checkKey]?.health;
    found.push({ key: cause.nodeId + "/" + cause.checkKey, nodeId: cause.nodeId, name: node.name, tone: "err", since: cause.since, what: "failed",
      ...(cause.checkKey !== "infra" && { checkKey: cause.checkKey }), message: cause.row ? reading?.message : undefined, others: kept });
  }
  for (const server of servers) if (server.state === "silent" && !told.has(server.id)) lost(server, server.silent!.since, []);
  for (const { uid, what, value, since, name, left, fullAt } of high) {
    const server = byUid.get(uid), key = server?.id + "/" + what, disk = { name, value, left, fullAt }, more = found.find(one => one.key === key && one.disks);
    if (more) more.disks!.push(disk);
    else if (server?.state === "ok") found.push({ key, nodeId: server.id, name: server.name, tone: "warn", what, value, since, others: [], ...(what === "disk" && { disks: [disk] }) });
  }
  return found.sort(byUrgency);
}
const byUrgency = (a: Attention, b: Attention) => Number(b.tone === "err") - Number(a.tone === "err") || (b.since ?? 0) - (a.since ?? 0);

/** Not while somebody works on the server, or paused it. */
export const inTrouble = ({ state, troubleSince }: Job) => troubleSince !== null && (state === "failed" || state === "missed");
/** Together with the jobs that went wrong. Those say nothing about the server, so only the list has them. */
export const withJobs = (found: Attention[], jobs: Job[]): Attention[] => [...found, ...jobs.filter(inTrouble).map((job): Attention =>
  ({ key: "job/" + job.id, nodeId: job.nodeId, name: job.nodeName, tone: job.state === "failed" ? "err" : "warn", since: job.troubleSince, what: job.state === "failed" ? "jobFailed" : "jobMissed", others: [], job }))].sort(byUrgency);

export interface Check { key: string; nodeId: string; checkKey: string; status: string }
const RANK = ["err", "warn", "unknown", "maintenance", "ok"];
/** Everything else that is checked: programs, and nodes that are no servers. */
export function checksOf(nodes: Nodes, statusOf: (node: LabNode, checkKey: string) => string): Check[] {
  const checks: Check[] = [];
  walk(nodes, node => {
    for (const checkKey of Object.keys(node.currentHealth?.checks ?? {})) {
      if (checkKey === "infra" && hasUsage(node.meta?.probe)) continue;
      const status = statusOf(node, checkKey);
      if (status !== "unmonitored") checks.push({ key: node.id + "/" + checkKey, nodeId: node.id, checkKey, status });
    }
  });
  return checks.map((check, i) => ({ check, i })).sort((a, b) => RANK.indexOf(a.check.status) - RANK.indexOf(b.check.status) || a.i - b.i).map(({ check }) => check);
}

/** Networks are measured in bits, a second at a time. */
export const mbps = (...bytes: (number | null | undefined)[]) => bytes.every(one => one === null || one === undefined) ? null
  : bytes.reduce<number>((sum, one) => sum + (one ?? 0), 0) * 8 / 1e6;
export const sumOf = (a: (number | null)[] = [], b: (number | null)[] = []) => Array.from({ length: Math.max(a.length, b.length) }, (_, i) => mbps(a[i], b[i]));

export type Shape = "tiles" | "table";
const SHAPE = "dorack-monitoring-shape";
export function savedShape(store: Pick<Storage, "getItem"> = localStorage): Shape | undefined {
  try { return (["tiles", "table"] as const).find(shape => shape === store.getItem(SHAPE)); } catch { return undefined; }
}
export function keepShape(shape: Shape, store: Pick<Storage, "setItem"> = localStorage) {
  try { store.setItem(SHAPE, shape); } catch { /* for as long as the page is open */ }
}

const VIEWS = "dorack-monitoring-views";
export function savedViews(store: Pick<Storage, "getItem"> = localStorage): string[] {
  try {
    const views = JSON.parse(store.getItem(VIEWS) ?? "[]");
    return Array.isArray(views) ? views.filter((view): view is string => typeof view === "string" && !!view.trim()).slice(0, 20) : [];
  } catch { return []; }
}
export function keepViews(views: string[], store: Pick<Storage, "setItem"> = localStorage) {
  try { store.setItem(VIEWS, JSON.stringify(views)); } catch { /* for as long as the page is open */ }
}
