import type { ReactNode } from "react";
import { iconForNode, iconForType, type IconKind, type IconNode } from "@/lib/icon-map";
import "./NodeIcon.css";

// All equipment shares the same 2:1 projection and light source.
// x,y is the centre of the top face. r is half its width.
function block(x: number, y: number, r: number, depth: number) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <path fill="var(--facet-left)" d={`M${-r} 0L0 ${r / 2}v${depth}l${-r} ${-r / 2}Z`} />
      <path fill="var(--facet-right)" d={`M${r} 0L0 ${r / 2}v${depth}l${r} ${-r / 2}Z`} />
      <path fill="var(--facet-top)" d={`M0 ${-r / 2}L${r} 0 0 ${r / 2} ${-r} 0Z`} />
    </g>
  );
}

// x,y is the centre of the lid. rx and ry are its radii.
function drum(x: number, y: number, rx: number, ry: number, depth: number) {
  const seam = rx * 0.35, rise = ry * 0.93;
  return (
    <g transform={`translate(${x} ${y})`}>
      <path fill="var(--facet-left)" d={`M${-rx} 0v${depth}a${rx} ${ry} 0 0 0 ${2 * rx} 0v${-depth}Z`} />
      <path fill="var(--facet-right)" d={`M${seam} 0v${depth + rise}Q${rx} ${depth + rise * 0.78} ${rx} ${depth}v${-depth}Z`} />
      <ellipse rx={rx} ry={ry} fill="var(--facet-top)" />
    </g>
  );
}

function rack(y: number) {
  return (
    <g transform={`translate(0 ${y})`}>
      {block(24, 0, 17, 8)}
      <path d="M10 4l11 5.5" stroke="var(--facet-ink)" strokeWidth="3" strokeLinecap="butt" />
      <circle cx="28" cy="10" r="1.4" fill="#e6f5ff" />
    </g>
  );
}

// Construct the artwork once. The type-to-icon mapping and overrides live in icon-map.
const glyphs: Record<IconKind, ReactNode> = {
  router: (
    <>
      {block(24, 21, 22, 9)}
      <path d="M12 21h24m-20-2.6L12 21l4 2.6m16-5.2 4 2.6-4 2.6M24 14.5v13m-3-11 3-2 3 2m-6 9 3 2 3-2" stroke="var(--facet-ink)" strokeWidth="1.9" />
      <path d="M6 28l3 1.5m2.5 1.25 3 1.5m2.5 1.25 3 1.5" stroke="var(--facet-ink)" strokeWidth="3" strokeLinecap="butt" />
    </>
  ),
  host: (
    <>
      {rack(29)}
      {rack(19)}
      {rack(9)}
    </>
  ),
  vm: (
    <>
      <g opacity="0.78">{block(24, 30, 21, 6)}</g>
      <path d="M7 34l8 4" stroke="var(--facet-ink)" strokeWidth="2.2" />
      <path d="M13 28l11 5.5L35 28 24 22.5Z" fill="var(--facet-ink)" />
      <path className="node-icon-fine" d="M12 16v9m24-9v9M24 23v9" stroke="var(--facet-left)" strokeWidth="1.4" strokeDasharray="2 3" />
      {block(24, 10, 13, 12)}
    </>
  ),
  ct: (
    <>
      {block(24, 15, 20, 17)}
      <path d="M9 22v9m6-6v9m5-6v9m9-9v9m6-12v9m5-12v9" stroke="var(--facet-ink)" strokeWidth="2.5" />
    </>
  ),
  cluster: (
    <>
      <path fill="var(--facet-ink)" d="M2 30l22 11v4L2 34Z" />
      <path fill="var(--facet-ink)" d="M46 30 24 41v4l22-11Z" />
      <path fill="var(--facet-right)" d="M24 19 46 30 24 41 2 30Z" />
      {block(24, 9, 9, 10)}
      {block(13, 21, 9, 10)}
      {block(35, 21, 9, 10)}
    </>
  ),
  ns: (
    <>
      <path d="M4 16V9Q4 5 8 5h8m16 0h8q4 0 4 4v7m0 16v7q0 4-4 4h-8m-16 0H8q-4 0-4-4v-7" stroke="var(--facet-top)" strokeWidth="3.2" />
      {block(24, 13, 8.5, 4)}
      {block(13, 22, 8.5, 4)}
      {block(35, 22, 8.5, 4)}
      {block(24, 31, 8.5, 4)}
    </>
  ),
  tier: (
    <>
      {block(24, 33, 19, 3)}
      {block(24, 23, 19, 3)}
      {block(24, 13, 19, 3)}
    </>
  ),
  svc: (
    <>
      {block(24, 14, 18, 19)}
      <path d="m9 20 11 5.5v5L9 25Z" fill="var(--facet-ink)" />
      <path className="node-icon-fine" d="m12 24 1 .5" stroke="#e7f1fc" strokeWidth="2" />
      <path d="m30 26 6-3m-6 8 6-3" stroke="var(--facet-top)" strokeWidth="2" />
    </>
  ),
  pvc: (
    <>
      <path d="M7 12v24a17 7 0 0 0 34 0V12Z" fill="var(--facet-left)" />
      <path d="M31 14v28q10-2 10-6V12Z" fill="var(--facet-right)" />
      <ellipse cx="24" cy="12" rx="17" ry="7" fill="var(--facet-top)" />
      <path d="M7 20a17 7 0 0 0 34 0M7 28a17 7 0 0 0 34 0" stroke="var(--facet-ink)" strokeWidth="2" />
    </>
  ),
  share: (
    <>
      {block(24, 14, 19, 11)}
      <path d="M24 27v10M7 37h34" stroke="var(--facet-left)" strokeWidth="3" />
      <path d="M4 34h7v7H4Zm16 0h8v7h-8zm17 0h7v7h-7z" fill="var(--facet-top)" />
    </>
  ),
  cron: (
    <>
      <circle cx="26" cy="26" r="18" fill="var(--facet-right)" />
      <circle cx="22" cy="24" r="17" fill="var(--facet-top)" />
      <path d="M22 14v11l7 4M17 4h10" stroke="var(--facet-ink)" strokeWidth="3.5" />
    </>
  ),
  ext: (
    <g stroke="#eff8ff" strokeWidth="1.8">
      <circle cx="24" cy="24" r="19" fill="var(--facet-left)" />
      <ellipse cx="24" cy="24" rx="9" ry="19" />
      <path d="M5 24h38M9 13q15 6 30 0M9 35q15-6 30 0" />
    </g>
  ),
  app: (
    <>
      <rect x="3" y="7" width="42" height="34" rx="5" fill="var(--facet-left)" />
      <rect x="6" y="16" width="36" height="22" rx="2" fill="var(--facet-ink)" />
      <path d="M9 28h7l4-7 6 12 4-7h9" stroke="var(--facet-top)" strokeWidth="2.5" />
      <path className="node-icon-fine" d="M8 12h3m2 0h3" stroke="var(--facet-ink)" strokeWidth="2.5" />
    </>
  ),
  // Several of them working as one.
  db: (
    <>
      {drum(35, 10, 10, 4, 17)}
      {drum(18, 16, 14, 5.5, 21)}
      <path d="M4 23a14 5.5 0 0 0 28 0M4 30a14 5.5 0 0 0 28 0" stroke="var(--facet-ink)" strokeWidth="2" />
    </>
  ),
  mcp: (
    <>
      <path d="M17 5v11M31 5v11M24 36v8" stroke="var(--facet-left)" strokeWidth="4.5" />
      <path fill="var(--facet-top)" d="M9 16h30v6a15 14 0 0 1-30 0Z" />
      <path fill="var(--facet-right)" d="M24 16h15v6a15 14 0 0 1-15 14Z" />
    </>
  ),
};

// A resolved icon always carries its own colour, including picker previews.
type NodeIconProps = { size?: number } & (
  | { node: IconNode | null | undefined }
  | { kind: IconKind }
);

export function NodeIcon(props: NodeIconProps) {
  const { size = 18 } = props;
  const kind = "node" in props ? iconForNode(props.node) : props.kind;
  // An MCP server has the colour of what runs it, as on the map.
  const palette = kind === "mcp" && "node" in props ? iconForType(props.node?.type || props.node?.kind) : kind;

  return (
    <svg
      className="dorack-node-icon"
      data-palette={palette}
      data-icon-kind={kind}
      data-compact={size <= 20 || undefined}
      width={size}
      height={size}
      viewBox="0 0 48 48"
      aria-hidden="true"
      fill="none"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      {glyphs[kind] ?? glyphs.svc}
    </svg>
  );
}
