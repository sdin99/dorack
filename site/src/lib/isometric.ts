// Boxes and floors seen from above at an angle, as SVG paths. Both the large
// drawing (stack.ts) and the three small ones (pillars.ts) are made of these.
// The colors are classes: see src/styles/landing.css.

/** From a place on a floor (u across, v deep, z up) to "x y" in the SVG. */
export type Place = (u: number, v: number, z: number) => string;

export const view = (x: number, y: number, size: number, flat = 0.335): Place => (u, v, z) =>
  `${(x + (u - v) * size).toFixed(1)} ${(y + (u + v) * size * flat - z).toFixed(1)}`;

const face = (name: string, points: string[]) => `<path class="${name}" d="M${points.join("L")}Z"/>`;

/** The three sides you can see: left, right and top. x and y are half the width and depth. */
export function box(at: Place, u: number, v: number, z: number, height: number, x: number, y: number) {
  const top = z + height;
  return (
    face("l", [at(u - x, v + y, top), at(u + x, v + y, top), at(u + x, v + y, z), at(u - x, v + y, z)]) +
    face("r", [at(u + x, v + y, top), at(u + x, v - y, top), at(u + x, v - y, z), at(u + x, v + y, z)]) +
    face("t", [at(u - x, v - y, top), at(u + x, v - y, top), at(u + x, v + y, top), at(u - x, v + y, top)])
  );
}

/** A floor with its surface at height z. */
export function floor(at: Place, from: number, to: number, depth: number, z: number, across: number, deep: number) {
  let lines = "";
  for (let i = 1; i < across; i++) {
    const u = from + ((to - from) * i) / across;
    lines += `M${at(u, 0, z)}L${at(u, depth, z)}`;
  }
  for (let i = 1; i < deep; i++) {
    const v = (depth * i) / deep;
    lines += `M${at(from, v, z)}L${at(to, v, z)}`;
  }
  return `<g class="floor">${box(at, (from + to) / 2, depth / 2, z - 7, 7, (to - from) / 2, depth / 2)}<path class="tiles" d="${lines}"/></g>`;
}
