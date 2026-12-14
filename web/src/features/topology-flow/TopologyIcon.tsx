import type { ReactNode } from "react";
import type { IconKind } from "@/lib/icon-map";

// All equipment shares the same 2:1 projection and light source.
// x,y is the centre of the top face. r is half its width.
function block(x: number, y: number, r: number, depth: number, blue = false) {
  const top = blue ? "#cee1ff" : "#dce6f4";
  const left = blue ? "#88afea" : "#97acc7";
  const right = blue ? "#547ebd" : "#657d9c";
  return (
    <g transform={`translate(${x} ${y})`}>
      <path fill={left} d={`M${-r} 0L0 ${r / 2}v${depth}l${-r} ${-r / 2}Z`} />
      <path fill={right} d={`M${r} 0L0 ${r / 2}v${depth}l${r} ${-r / 2}Z`} />
      <path fill={top} d={`M0 ${-r / 2}L${r} 0 0 ${r / 2} ${-r} 0Z`} />
    </g>
  );
}

function rack(y: number) {
  return (
    <g transform={`translate(0 ${y})`}>
      {block(24, 0, 17, 8)}
      <path d="M10 4l11 5.5" stroke="#293b50" strokeWidth="3" strokeLinecap="butt" />
      <circle cx="28" cy="10" r="1.4" fill="#e6f5ff" />
    </g>
  );
}

// Construct the artwork once. The type-to-icon mapping and overrides live in icon-map.
const glyphs: Record<IconKind, ReactNode> = {
  router: (
    <>
      {block(24, 21, 22, 9)}
      <path d="M12 21h24m-20-2.6L12 21l4 2.6m16-5.2 4 2.6-4 2.6M24 14.5v13m-3-11 3-2 3 2m-6 9 3 2 3-2" stroke="#3f536a" strokeWidth="1.9" />
      <path d="M6 28l3 1.5m2.5 1.25 3 1.5m2.5 1.25 3 1.5" stroke="#354a63" strokeWidth="3" strokeLinecap="butt" />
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
      {block(24, 30, 21, 6)}
      <path d="M7 34l8 4" stroke="#36495e" strokeWidth="2.2" />
      <path d="M13 28l11 5.5L35 28 24 22.5Z" fill="#577495" />
      <path d="M12 16v9m24-9v9M24 23v9" stroke="#94b5dc" strokeWidth="1.4" strokeDasharray="2 3" />
      {block(24, 10, 13, 12, true)}
    </>
  ),
  ct: (
    <>
      {block(24, 15, 20, 17)}
      <path d="M9 22v9m6-6v9m5-6v9m9-9v9m6-12v9m5-12v9" stroke="#384e68" strokeWidth="2.5" />
    </>
  ),
  cluster: (
    <>
      <path fill="#425674" d="M2 30l22 11v4L2 34Z" />
      <path fill="#394969" d="M46 30 24 41v4l22-11Z" />
      <path fill="#647da0" d="M24 19 46 30 24 41 2 30Z" />
      {block(24, 9, 9, 10, true)}
      {block(13, 21, 9, 10, true)}
      {block(35, 21, 9, 10, true)}
    </>
  ),
  ns: (
    <>
      <path d="M4 16V9Q4 5 8 5h8m16 0h8q4 0 4 4v7m0 16v7q0 4-4 4h-8m-16 0H8q-4 0-4-4v-7" stroke="#b2c8eb" strokeWidth="3.2" />
      {block(24, 13, 8.5, 4, true)}
      {block(13, 22, 8.5, 4, true)}
      {block(35, 22, 8.5, 4, true)}
      {block(24, 31, 8.5, 4, true)}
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
      <path d="m9 20 11 5.5v5L9 25Z" fill="#3c5069" />
      <path d="m12 24 1 .5" stroke="#e7f1fc" strokeWidth="2" />
      <path d="m30 26 6-3m-6 8 6-3" stroke="#bcd0e5" strokeWidth="2" />
    </>
  ),
  pvc: (
    <>
      <path d="M7 12v24a17 7 0 0 0 34 0V12Z" fill="#97acc7" />
      <path d="M31 14v28q10-2 10-6V12Z" fill="#657d9c" />
      <ellipse cx="24" cy="12" rx="17" ry="7" fill="#dce6f4" />
      <path d="M7 20a17 7 0 0 0 34 0M7 28a17 7 0 0 0 34 0" stroke="#384e68" strokeWidth="2" />
    </>
  ),
  share: (
    <>
      {block(24, 14, 19, 11)}
      <path d="M24 27v10M7 37h34" stroke="#97acc7" strokeWidth="3" />
      <path d="M4 34h7v7H4Zm16 0h8v7h-8zm17 0h7v7h-7z" fill="#cee1ff" />
    </>
  ),
  cron: (
    <>
      <circle cx="26" cy="26" r="18" fill="#657d9c" />
      <circle cx="22" cy="24" r="17" fill="#dce6f4" />
      <path d="M22 14v11l7 4M17 4h10" stroke="#3f536a" strokeWidth="3.5" />
    </>
  ),
  ext: (
    <g stroke="#e7f3ff" strokeWidth="1.8">
      <circle cx="24" cy="24" r="19" fill="#8da9cd" />
      <ellipse cx="24" cy="24" rx="9" ry="19" />
      <path d="M5 24h38M9 13q15 6 30 0M9 35q15-6 30 0" />
    </g>
  ),
  app: (
    <>
      <rect x="3" y="7" width="42" height="34" rx="5" fill="#afc3e0" />
      <rect x="6" y="16" width="36" height="22" rx="2" fill="#354659" />
      <path d="M9 28h7l4-7 6 12 4-7h9" stroke="#d3e4f9" strokeWidth="2.5" />
      <path d="M8 12h3m2 0h3" stroke="#34445b" strokeWidth="2.5" />
    </>
  ),
};

export function TopologyIcon({ kind }: { kind: IconKind }) {
  return (
    <svg className="sorack-node-icon" width="36" height="36" viewBox="0 0 48 48"
      aria-hidden="true" fill="none" strokeLinejoin="round" strokeLinecap="round">
      {glyphs[kind] ?? glyphs.svc}
    </svg>
  );
}
