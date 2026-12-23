// The app's node icons, for the map and the section markers on the landing page.
// Shapes and palettes come from web/src/components/icons/NodeIcon.{tsx,css}.

const block = (x: number, y: number, r: number, d: number) =>
  `<g transform="translate(${x} ${y})">` +
  `<path fill="var(--facet-left)" d="M${-r} 0L0 ${r / 2}v${d}l${-r} ${-r / 2}Z"/>` +
  `<path fill="var(--facet-right)" d="M${r} 0L0 ${r / 2}v${d}l${r} ${-r / 2}Z"/>` +
  `<path fill="var(--facet-top)" d="M0 ${-r / 2}L${r} 0 0 ${r / 2} ${-r} 0Z"/></g>`;

const unit = (y: number) =>
  `<g transform="translate(0 ${y})">${block(24, 0, 17, 8)}` +
  `<path d="M10 4l11 5.5" stroke="var(--facet-ink)" stroke-width="3" stroke-linecap="butt"/>` +
  `<circle cx="28" cy="10" r="1.4" fill="#e6f5ff"/></g>`;

const shapes = {
  router: block(24, 21, 22, 9) +
    `<path d="M12 21h24m-20-2.6L12 21l4 2.6m16-5.2 4 2.6-4 2.6M24 14.5v13m-3-11 3-2 3 2m-6 9 3 2 3-2" stroke="var(--facet-ink)" stroke-width="1.9"/>` +
    `<path d="M6 28l3 1.5m2.5 1.25 3 1.5m2.5 1.25 3 1.5" stroke="var(--facet-ink)" stroke-width="3" stroke-linecap="butt"/>`,
  host: unit(29) + unit(19) + unit(9),
  vm: `<g opacity=".78">${block(24, 30, 21, 6)}</g>` +
    `<path d="M7 34l8 4" stroke="var(--facet-ink)" stroke-width="2.2"/>` +
    `<path d="M13 28l11 5.5L35 28 24 22.5Z" fill="var(--facet-ink)"/>` + block(24, 10, 13, 12),
  service: block(24, 14, 18, 19) +
    `<path d="m9 20 11 5.5v5L9 25Z" fill="var(--facet-ink)"/>` +
    `<path d="m30 26 6-3m-6 8 6-3" stroke="var(--facet-top)" stroke-width="2"/>`,
  cron: `<circle cx="26" cy="26" r="18" fill="var(--facet-right)"/><circle cx="22" cy="24" r="17" fill="var(--facet-top)"/>` +
    `<path d="M22 14v11l7 4M17 4h10" stroke="var(--facet-ink)" stroke-width="3.5"/>`,
  runbook: block(24, 19, 21, 11) +
    `<path d="M14 18.5l11 5.4M19 16l11 5.4M24 13.5l7 3.4" stroke="var(--facet-ink)" stroke-width="2.4"/>` +
    `<path d="M4 25l19 9.5" stroke="#fff" stroke-width="2" opacity=".75"/>`,
  external: `<g stroke="#eff8ff" stroke-width="1.8"><circle cx="24" cy="24" r="19" fill="var(--facet-left)"/>` +
    `<ellipse cx="24" cy="24" rx="9" ry="19"/><path d="M5 24h38M9 13q15 6 30 0M9 35q15-6 30 0"/></g>`,
  container: block(24, 15, 20, 17) +
    `<path d="M9 22v9m6-6v9m5-6v9m9-9v9m6-12v9m5-12v9" stroke="var(--facet-ink)" stroke-width="2.5"/>`,
};

export type Kind = keyof typeof shapes;

// card on dark, card on light, then the four facets
const palettes: Record<string, string[]> = {
  router: ["#1c3033", "#e0f1f1", "#ace6e2", "#65babd", "#3a818b", "#193e48"],
  host: ["#282d34", "#edf0f4", "#e3e8ef", "#a8b4c5", "#73849b", "#34465a"],
  vm: ["#1f2d41", "#e4efff", "#b0d5ff", "#659fe6", "#3c6da9", "#1c4268"],
  service: ["#30283e", "#f1eafa", "#e3d5ff", "#ba99e1", "#8768b4", "#534171"],
  runbook: ["#332d28", "#f5ede2", "#f1ddc1", "#c4a581", "#937553", "#564630"],
  external: ["#1d303d", "#e1f2fb", "#bfe7fb", "#8ac9ed", "#4d8eb9", "#27495e"],
};
const shared: Partial<Record<Kind, string>> = { cron: "service", container: "vm" };

export function palette(kind: Kind) {
  const [dark, light, top, left, right, ink] = palettes[shared[kind] ?? kind];
  return `--card-dark:${dark};--card-light:${light};--facet-top:${top};--facet-left:${left};--facet-right:${right};--facet-ink:${ink}`;
}

export const icon = (kind: Kind) =>
  `<svg class="ni" viewBox="0 0 48 48" fill="none" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true" style="${palette(kind)}">${shapes[kind]}</svg>`;
