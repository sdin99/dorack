// The drawing at the top of the landing page: four floors of nodes, and what
// goes down with the one you select. The build draws the first state, and the
// page draws it again in the browser after each selection.
import { nodes, type Node } from "./example";
import { box, floor, view } from "./isometric";

/** Words in the drawing. {n}, {all} and {bad} are replaced with numbers. */
export interface StackText {
  floors: string[];
  /** What one node on each floor is. */
  kinds: string[];
  floorCount: string;
  floorHit: string;
  stopped: string;
  affected: string;
  affectedCount: string;
  affectedNone: string;
  affectedNoneMore: string;
  alerts: string;
  alertCount: string;
  alertSeparate: string;
  alertAlone: string;
  /** Per floor, for one and for several. */
  counts: [string, string][];
}

export const viewBox = "0 14 912 700";

const GAP = 158;
const DEPTH = 5.1;
const HALF = 0.5;
const HEIGHT = [20, 34, 24, 17];
const ENDS = [[3.1, 11.6], [0, 17.2], [0, 17.2], [0, 17.2]];
const at = view(275, 496, 37);

const byId = new Map(nodes.map((n) => [n.id, n]));
const get = (id: string) => byId.get(id)!;
const needs = (n: Node) => (n.parent ? [...n.needs, n.parent] : n.needs);
const point = (place: string) => place.split(" ").map(Number) as [number, number];
const fill = (text: string, values: Record<string, number>) => text.replace(/\{(\w+)\}/g, (_, key) => String(values[key]));

export const isNode = (id: string | undefined): id is string => id !== undefined && byId.has(id);

// Where each node stands. A VM or a service stands above the host it runs on.
const seats = new Map<string, { u: number; v: number }>();
const hosts = nodes.filter((n) => n.floor === 1);
const column = (n: Node): number => (n.floor > 1 ? column(get(n.parent!)) : 1.5 + hosts.indexOf(n) * 2.04);
nodes.filter((n) => n.floor === 0).forEach((n, i) => seats.set(n.id, { u: 5.6 + i * 3.6, v: DEPTH / 2 }));
for (const n of hosts) seats.set(n.id, { u: column(n), v: DEPTH / 2 });
for (const level of [2, 3]) {
  for (const host of hosts) {
    const group = nodes.filter((n) => n.floor === level && column(n) === column(host));
    const step = group.length > 3 ? 1.2 : 1.42;
    group.forEach((n, i) => seats.set(n.id, { u: column(n), v: DEPTH / 2 + (i - (group.length - 1) / 2) * step }));
  }
}
const seat = (id: string) => seats.get(id)!;

/** The nodes that go down with this one, and how many steps away each is. */
export function impact(cause: string) {
  const far = new Map([[cause, 0]]);
  for (let step = 1, before = 0; before !== far.size; step++) {
    before = far.size;
    for (const n of nodes) if (!far.has(n.id) && needs(n).some((id) => far.get(id) === step - 1)) far.set(n.id, step);
  }
  return far;
}

/** A name on a flag above a node. */
export function flag(id: string, name = "tag") {
  const { u, v } = seat(id);
  const level = get(id).floor;
  const [x, y] = point(at(u, v, level * GAP + HEIGHT[level]));
  const width = 26 + id.length * 8.6;
  return `<g class="${name}" aria-hidden="true"><path d="M${x} ${y}V${y - 20}"/><rect x="${x - width / 2}" y="${y - 46}" width="${width}" height="27" rx="2"/><text x="${x}" y="${y - 27.5}">${id}</text></g>`;
}

export function drawStack(cause: string, text: StackText) {
  const far = impact(cause);
  const delay = (id: string, more = 0) => `style="--d:${(far.get(id) ?? 0) + more}"`;
  let svg = "";

  for (let level = 0; level < 4; level++) {
    const z = level * GAP;
    const here = nodes.filter((n) => n.floor === level);
    const lines = here
      .flatMap((n) => needs(n).map((id) => {
        const from = get(id);
        return { n, from, red: far.has(n.id) && far.has(id) && far.get(n.id) === far.get(id)! + 1, held: n.parent === id };
      }))
      .filter((line) => line.red || line.held)
      .sort((a, b) => Number(a.red) - Number(b.red));

    // A line from a lower floor comes up under this one.
    for (const { n, from, red } of lines) {
      if (from.floor === level) continue;
      const { u, v } = seat(from.id);
      svg += `<path class="up${red ? " red" : ""}" ${delay(n.id)} pathLength="1" d="M${at(u, v, from.floor * GAP + HEIGHT[from.floor])}L${at(u, v, z)}"/>`;
    }
    const [start, end] = ENDS[level];
    svg += floor(at, start, end, DEPTH, z, Math.round((end - start) / 0.85), 6);

    const holes = new Set<string>();
    for (const { n, from, red } of lines) {
      const a = seat(from.id), b = seat(n.id);
      const corner = from.floor === level ? at(a.u, b.v, z) : at(b.u, a.v, z);
      svg += `<path class="on${red ? " red" : ""}" ${delay(n.id, 0.4)} pathLength="1" d="M${at(a.u, a.v, z)}L${corner}L${at(b.u, b.v, z)}"/>`;
      if (from.floor === level || holes.has(from.id + red)) continue;
      holes.add(from.id + red);
      const [x, y] = point(at(a.u, a.v, z));
      svg += `<ellipse class="hole${red ? " red" : ""}" ${delay(n.id)} cx="${x}" cy="${y}" rx="4.6" ry="2"/>`;
    }

    // The far ones first, so that the near ones cover them.
    for (const n of [...here].sort((a, b) => seat(a.id).u + seat(a.id).v - seat(b.id).u - seat(b.id).v)) {
      const { u, v } = seat(n.id);
      const state = n.id === cause ? " cause" : far.has(n.id) ? " bad" : "";
      svg += `<g class="block${state}" data-node="${n.id}" role="button" aria-label="${n.id}" aria-pressed="${n.id === cause}" tabindex="${n.id === cause ? 0 : -1}" ${delay(n.id, 0.7)}>${box(at, u, v, z, HEIGHT[level], HALF, HALF)}</g>`;
    }
  }

  for (let level = 0; level < 4; level++) {
    const here = nodes.filter((n) => n.floor === level);
    const bad = here.filter((n) => far.has(n.id)).length;
    const [x, y] = point(at(ENDS[level][0], DEPTH, level * GAP));
    svg += `<g class="name"><text x="${x - 14}" y="${y - 2}">${text.floors[level]}</text><text class="n${bad ? " red" : ""}" x="${x - 14}" y="${y + 17}">${fill(bad ? text.floorHit : text.floorCount, { all: here.length, bad, n: here.length })}</text></g>`;
  }
  return svg + flag(cause);
}

/** The three numbers under the drawing. */
export function drawNumbers(cause: string, text: StackText) {
  const down = [...impact(cause).keys()];
  const rest = down.filter((id) => id !== cause);
  const perFloor = text.counts
    .map(([one, many], level) => ({ n: rest.filter((id) => get(id).floor === level).length, one, many }))
    .filter(({ n }) => n)
    .map(({ n, one, many }) => fill(n === 1 ? one : many, { n }).replaceAll(" ", "\u00a0")); // Breaks after a comma only.
  const item = (term: string, value: string, more: string, name = "") =>
    `<div><dt>${term}</dt><dd class="value${name}">${value}</dd><dd class="more">${more}</dd></div>`;
  return (
    item(text.stopped, cause, text.kinds[get(cause).floor], " cause") +
    item(text.affected, rest.length ? fill(text.affectedCount, { n: rest.length }) : text.affectedNone, perFloor.join(", ") || text.affectedNoneMore) +
    item(text.alerts, text.alertCount, rest.length ? fill(text.alertSeparate, { n: down.length }) : text.alertAlone)
  );
}

/** The node next to this one, for the arrow keys. */
export function neighbor(id: string, key: string): string | undefined {
  const n = get(id);
  const { u, v } = seat(id);
  const level = n.floor + (key === "ArrowUp" ? 1 : key === "ArrowDown" ? -1 : 0);
  const row = nodes.filter((m) => m.floor === level).sort((a, b) => seat(a.id).u - seat(b.id).u || seat(a.id).v - seat(b.id).v);
  if (key === "ArrowLeft" || key === "ArrowRight") return row[row.indexOf(n) + (key === "ArrowRight" ? 1 : -1)]?.id;
  const distance = (m: Node) => Math.hypot(seat(m.id).u - u, seat(m.id).v - v);
  return row.sort((a, b) => distance(a) - distance(b))[0]?.id;
}
