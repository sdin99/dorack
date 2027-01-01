// The three small drawings on the landing page: a topology, measurements, and
// a runbook. Drawn at build time only.
import { box, floor, view } from "./isometric";

const svg = (body: string) => `<svg class="stack small" viewBox="0 0 360 210" aria-hidden="true">${body}</svg>`;
const nearLast = (a: number[], b: number[]) => a[0] + a[1] - b[0] - b[1];

function topology() {
  const at = view(150, 62, 26);
  const places = [[1.5, 2.6, 24], [4.3, 1.2, 17], [4.3, 2.6, 17], [4.3, 4, 17], [7, 0.9, 14], [7, 2.1, 14], [7, 3.3, 14], [7, 4.4, 14]];
  const bad = new Set([1, 2, 4, 5]);
  const state = (i: number) => (i === 0 ? " cause" : bad.has(i) ? " bad" : "");
  const lines = [[0, 3], [3, 6], [3, 7], [2, 5], [0, 1], [0, 2], [1, 4]].map(([a, b]) => {
    const [from, to] = [places[a], places[b]];
    const middle = (from[0] + to[0]) / 2;
    return `<path class="on${bad.has(b) ? " red" : ""}" d="M${at(from[0], from[1], 0)}L${at(middle, from[1], 0)}L${at(middle, to[1], 0)}L${at(to[0], to[1], 0)}"/>`;
  });
  const blocks = places
    .map((place, i) => ({ place, i }))
    .sort((a, b) => nearLast(a.place, b.place))
    .map(({ place: [u, v, height], i }) => `<g class="block${state(i)}">${box(at, u, v, 0, height, 0.5, 0.5)}</g>`);
  return svg(floor(at, 0, 8.4, 5.2, 0, 8, 5) + lines.join("") + blocks.join(""));
}

// Two rows of measurements over time. 0 is a check that failed.
function monitoring() {
  const at = view(146, 78, 26);
  const rows = [[26, 34, 30, 44, 38, 52, 60, 46, 40], [12, 15, 11, 17, 14, 0, 0, 16, 13]];
  const bars = rows
    .flatMap((row, j) => row.map((height, i) => [0.72 + i * 0.97, 1 + j * 2.1, height]))
    .sort(nearLast)
    .map(([u, v, height]) => `<g class="block${height ? "" : " cause"}">${box(at, u, v, 0, height || 3, 0.3, 0.55)}</g>`);
  return svg(floor(at, 0, 9.2, 4.2, 0, 9, 4) + bars.join(""));
}

// Three sheets. On the top one, the steps that are done are filled in.
function runbook() {
  const at = view(168, 64, 26);
  const sheets = [0, 17, 34].map((z) => `<g class="block sheet">${box(at, 3.6, 2.7, z, 5, 3.6, 2.7)}</g>`);
  const top = 39;
  const steps = [[0.95, 4.1, 1], [1.85, 3.3, 1], [2.75, 4.4, 1], [3.65, 2.8, 0], [4.5, 3.7, 0]].map(([v, width, done]) =>
    `<path class="mark${done ? " done" : ""}" d="M${at(0.9, v - 0.26, top)}L${at(1.42, v - 0.26, top)}L${at(1.42, v + 0.26, top)}L${at(0.9, v + 0.26, top)}Z"/>` +
    `<path class="ink" d="M${at(1.95, v, top)}L${at(1.95 + width, v, top)}"/>`);
  return svg(sheets.join("") + steps.join(""));
}

export const pillars = { topology: topology(), monitoring: monitoring(), runbook: runbook() };
