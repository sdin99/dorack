// The map at the top of the landing page. The build renders the first state
// into the page and the browser renders again when a node or the switch is used,
// both from here. Names and addresses are made up.
import { icon, palette, type Kind } from "./node-icons";

const nodes = {
  router: ["router", "NET", "Edge Router"],
  nas: ["host", "HOST", "Storage NAS"],
  hv: ["host", "HOST", "Hypervisor 01"],
  jellyfin: ["service", "SVC", "jellyfin"],
  immich: ["service", "SVC", "immich-server"],
  backup: ["cron", "CRON", "nightly-db-backup"],
  worker: ["vm", "VM", "k8s-worker-01"],
} satisfies Record<string, [Kind, string, string]>;

export type NodeId = keyof typeof nodes;
export type MapState = { selected: NodeId; down: boolean };

const words = [
  "healthy", "error", "issue", "timeout", "status", "links", "runbooks", "mount", "open", "noLinks", "noRunbook",
  "lastRun", "agent", "bookNas", "bookBackup", "bookWorker",
] as const;
export type MapText = Record<(typeof words)[number], string>;
export const mapText = (t: MapText) => Object.fromEntries(words.map((k) => [k, t[k]])) as MapText;

export const isNode = (id: string | undefined): id is NodeId => !!id && id in nodes;
export const start: MapState = { selected: "nas", down: true };

const mounts: NodeId[] = ["jellyfin", "immich", "backup"];
const tree: [NodeId, NodeId][] = [["router", "nas"], ["router", "hv"], ["hv", "worker"]];

const wide = {
  width: 200,
  at: { router: [0, 195], nas: [300, 100], hv: [300, 290], jellyfin: [600, 8], immich: [600, 100], backup: [600, 192], worker: [600, 290] },
};
const narrow = {
  width: 190,
  at: { nas: [0, 0], jellyfin: [62, 104], immich: [62, 190], backup: [62, 276] },
};

// Out to the right, down or up a shared column, then in: how the app draws its tree.
function elbow(x1: number, y1: number, x2: number, y2: number) {
  if (y1 === y2) return `M${x1} ${y1}H${x2}`;
  const x = x2 - 34, r = y2 > y1 ? 7 : -7;
  return `M${x1} ${y1}H${x - 7}Q${x} ${y1} ${x} ${y1 + r}V${y2 - r}Q${x} ${y2} ${x + 7} ${y2}H${x2}`;
}

export function mapHtml(size: "wide" | "narrow", { selected, down }: MapState, t: MapText) {
  const layout = size === "wide" ? wide : narrow, w = layout.width;
  const at = layout.at as Partial<Record<NodeId, number[]>>;
  const [nx, ny] = at.nas!, all = selected === "nas", lit = all || mounts.includes(selected);
  const on = (yes: boolean) => (yes ? " on" : "");
  let edges = "";
  if (size === "wide") {
    for (const [from, to] of tree) edges += `<path d="${elbow(at[from]![0] + w, at[from]![1] + 32, at[to]![0], at[to]![1] + 32)}"/>`;
    for (const id of mounts) edges += `<path class="mount${on(all || selected === id)}" d="${elbow(nx + w + 11, ny + 32, at[id]![0], at[id]![1] + 32)}"/>`;
    edges += `<path class="head${on(lit)}" d="M${nx + w + 2} ${ny + 32}l10-6v12Z"/>`;
  } else {
    // Each branch stops at the one above it, so the dots do not overlap.
    mounts.forEach((id, i) => {
      const [x, y] = at[id]!;
      edges += `<path class="mount${on(all || selected === id)}" d="M${x} ${y + 32}H33Q26 ${y + 32} 26 ${y + 25}V${i ? y - 54 : 74}"/>`;
    });
    edges += `<path class="head${on(lit)}" d="M26 66l6 9H20Z"/>`;
  }
  const label = lit
    ? `<span class="edge-label" style="${size === "wide" ? `left:${nx + w + 49}px;top:${ny + 82}px` : "left:64px;top:84px"}">${t.mount}${all ? ` ×${mounts.length}` : ""}</span>`
    : "";
  const cards = (Object.keys(at) as NodeId[]).map((id) => {
    const [kind, code, name] = nodes[id], bad = down && id === "nas", [x, y] = at[id]!;
    return `<button type="button" class="node${bad ? " bad" : ""}" data-node="${id}" aria-pressed="${selected === id}" style="left:${x}px;top:${y}px;width:${w}px;${palette(kind)}">` +
      `${icon(kind)}<span><span class="kind">${code}</span><span class="name">${name}</span></span><i role="img" aria-label="${bad ? t.error : t.healthy}"></i></button>`;
  });
  return `<svg class="edges" aria-hidden="true">${edges}</svg>${label}${cards.join("")}`;
}

export function panelHtml({ selected, down }: MapState, t: MapText) {
  const checks: Record<NodeId, string> = {
    router: "TCP 443", nas: "TCP 2049", hv: "Proxmox", jellyfin: "HTTP 200", immich: "HTTP 200", backup: t.lastRun, worker: t.agent,
  };
  const books: Partial<Record<NodeId, string>> = { nas: t.bookNas, backup: t.bookBackup, worker: t.bookWorker };
  const [kind, code, name] = nodes[selected], bad = down && selected === "nas", book = books[selected];
  const links: NodeId[] = selected === "nas" ? mounts : mounts.includes(selected) ? ["nas"] : [];
  const rows = links.map((id) =>
    `<button type="button" class="row" data-node="${id}">${icon(nodes[id][0])}${nodes[id][2]}<em>${t.mount} ${selected === "nas" ? "←" : "→"}</em></button>`);
  return `<header>${icon(kind)}<div><span class="kind">${code}</span><b>${name}</b></div></header>` +
    (bad ? `<div class="issue"><b>${t.issue}</b>${t.timeout}</div>` : "") +
    `<h2>${t.status}</h2><div class="row">${checks[selected]}<em class="${bad ? "err" : "ok"}">${bad ? t.error : t.healthy}</em></div>` +
    `<h2>${t.links}<span>${links.length}</span></h2>${rows.join("") || `<p>${t.noLinks}</p>`}` +
    `<h2>${t.runbooks}<span>${book ? 1 : 0}</span></h2>` +
    (selected === "nas" ? `<a class="row" href="#runbook">${book}<em>${t.open}</em></a>`
      : book ? `<div class="row">${book}</div>` : `<p>${t.noRunbook}</p>`);
}
