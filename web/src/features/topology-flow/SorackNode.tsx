// Custom React Flow node — matches the design's icon-card silhouette:
//   ┌────────────────────────────┐
//   │ [icon]  KIND        [▸ 6]  │  <- kind label + optional collapse/rollup pill
//   │ Name                       │
//   └────────────────────────────┘
// Tokens come from styles.css so any theme (dark/light) stays consistent.
// @ts-nocheck — Phase 3 POC.

import { Handle, Position, type NodeProps } from "@xyflow/react";
import { useTranslation } from "react-i18next";
import { NodeIcon } from "@/components/icons/NodeIcon";
import { SoftwareIcon, hasSoftwareIcon } from "@/components/icons/SoftwareIcon";
import { SOFTWARE } from "@/features/lab/node-detail-schema";
import { tagHue } from "@/lib/tag-color";
import { nodeToneColor } from "@/lib/node-status";
import { iconForType, kindLabelForType } from "@/lib/icon-map";

// Colour lives in @/lib/node-status so the map card and the sidebar tree
// cannot drift apart about the same node.

const HANDLE_STYLE = {
  width: 8,
  height: 8,
  background: "var(--border-strong)",
  border: "none",
};

export function SorackNode({ data, selected }: NodeProps) {
  const { t } = useTranslation();
  const {
    name,
    kind,
    status,
    monitored,
    isRoot,
    isLeaf,
    isDropTarget,
    iconKind: iconKindOverride,
    software,
    tags,
    dimmed,
    maintenance,
    hasChildren,
    isCollapsed,
    hiddenCount = 0,
    rollupIssueCount = 0,
    rollupWorstStatus = null,
    onToggleCollapse,
  } = data as {
    name: string;
    kind: string;
    status: string;
    monitored?: boolean;
    isRoot?: boolean;
    isLeaf?: boolean;
    isDropTarget?: boolean;
    iconKind?: string;
    software?: string[];
    tags?: string[];
    dimmed?: boolean;
    maintenance?: boolean;
    hasChildren?: boolean;
    isCollapsed?: boolean;
    hiddenCount?: number;
    rollupIssueCount?: number;
    rollupWorstStatus?: "err" | "warn" | null;
    onToggleCollapse?: () => void;
  };
  const iconKind = iconKindOverride ?? iconForType(kind);
  const kindLabel = kindLabelForType(kind);
  const statusColor = nodeToneColor({ status, monitored });

  // Drop-target wins visually over selection so the user always sees
  // where the reparent will land.
  const borderColor = isDropTarget
    ? "var(--accent)"
    : selected
    ? "var(--accent)"
    : "var(--border)";
  const shadow = isDropTarget
    ? "0 0 0 3px var(--accent-soft), 0 0 0 6px color-mix(in oklab, var(--accent) 25%, transparent)"
    : selected
    ? "0 0 0 3px var(--accent-soft)"
    : "none";
  const bg = isDropTarget
    ? "color-mix(in oklab, var(--accent) 10%, var(--surface-2))"
    : "var(--surface-2)";

  const collapseTitle = isCollapsed
    ? rollupIssueCount > 0
      ? t("map.collapse.expandWithIssues", {
          count: hiddenCount,
          issues: rollupIssueCount,
          defaultValue: `Expand ${hiddenCount} hidden child node(s) (${rollupIssueCount} warning/error)`,
        })
      : t("map.collapse.expand", {
          count: hiddenCount,
          defaultValue: `Expand ${hiddenCount} hidden child node(s)`,
        })
    : t("map.collapse.fold", { defaultValue: "Collapse child nodes" });

  return (
    <div
      style={{
        width: 200,
        background: bg,
        border: `1px solid ${borderColor}`,
        borderRadius: "var(--radius)",
        padding: "10px 12px",
        fontFamily: "var(--sans)",
        boxShadow: shadow,
        position: "relative",
        // Tag filter applies a low opacity so non-matching nodes recede but
        // the topology shape is preserved (vs hiding, which would break the
        // tree visually).
        opacity: dimmed ? 0.25 : 1,
        transition: "background 0.1s, box-shadow 0.1s, opacity 0.15s",
      }}
    >
      {/* status accent stripe on the left. Maintenance overrides with a
          diagonal striped pattern in a neutral grey, signalling that the
          collector is intentionally paused. */}
      <div
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          bottom: 0,
          width: 3,
          background: maintenance
            ? "repeating-linear-gradient(135deg, var(--fg-3) 0 3px, transparent 3px 6px)"
            : statusColor,
          borderTopLeftRadius: "var(--radius)",
          borderBottomLeftRadius: "var(--radius)",
        }}
      />

      {/* Handles are always present on both sides so drag-to-connect
          works between any pair of nodes — parent→child isn't the only
          relationship anymore (Phase 3D adds depends/mounts/routes).
          isRoot/isLeaf only dims the unused handle; it stays draggable. */}
      <Handle type="target" position={Position.Left} style={{ ...HANDLE_STYLE, opacity: isRoot ? 0.25 : 1 }} />
      <Handle type="source" position={Position.Right} style={{ ...HANDLE_STYLE, opacity: isLeaf ? 0.25 : 1 }} />

      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
        <span style={{ color: "var(--fg-2)", display: "flex" }}>
          <NodeIcon kind={iconKind} size={16} />
        </span>
        <span
          style={{
            fontFamily: "var(--mono)",
            fontSize: 10,
            color: "var(--fg-3)",
            letterSpacing: "0.08em",
          }}
        >
          {kindLabel}
        </span>
        {/* software (axis 2) badges live INLINE with the KIND label so every
            node stays the same height (uniform height = straight parent-child
            edges; see TopologyFlow's nodeHeight). */}
        {software && software.length > 0 && (
          <span style={{ display: "inline-flex", gap: 3, alignItems: "center" }}>
            {software.slice(0, 2).map((id) => {
              const swName = SOFTWARE[id]?.name || id;
              return (
                <span
                  key={id}
                  title={swName}
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    width: 14, height: 14,
                    borderRadius: 2,
                    color: "var(--accent)",
                    background: "color-mix(in oklab, var(--accent) 12%, transparent)",
                    border: "1px solid color-mix(in oklab, var(--accent) 35%, transparent)",
                    flexShrink: 0,
                  }}
                >
                  {hasSoftwareIcon(id) ? (
                    <SoftwareIcon id={id} size={9} />
                  ) : (
                    <span style={{ fontFamily: "var(--mono)", fontSize: 8 }}>
                      {swName.charAt(0).toUpperCase()}
                    </span>
                  )}
                </span>
              );
            })}
            {software.length > 2 && (
              <span
                title={software.slice(2).map((id) => SOFTWARE[id]?.name || id).join(", ")}
                style={{ fontFamily: "var(--mono)", fontSize: 9.5, color: "var(--fg-3)", paddingLeft: 1 }}
              >
                +{software.length - 2}
              </span>
            )}
          </span>
        )}
        {((tags && tags.length > 0) || hasChildren) && (
          <span style={{ marginLeft: "auto", display: "inline-flex", gap: 5, alignItems: "center" }}>
            {tags && tags.length > 0 && (
              <span style={{ display: "inline-flex", gap: 3, alignItems: "center" }}>
                {tags.slice(0, 2).map((tag) => (
                  <span
                    key={tag}
                    className="tag-dot"
                    style={{ ["--tg-h" as any]: tagHue(tag) }}
                    title={tag}
                  />
                ))}
              </span>
            )}
            {hasChildren && (
              <button
                type="button"
                className={
                  `sorack-collapse-pill nodrag nopan` +
                  ` ${isCollapsed ? "is-collapsed" : "is-expanded"}` +
                  `${isCollapsed && rollupWorstStatus ? ` has-${rollupWorstStatus}` : ""}`
                }
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleCollapse?.();
                }}
                title={collapseTitle}
                aria-label={collapseTitle}
                aria-expanded={!isCollapsed}
              >
                {isCollapsed ? (
                  <>
                    <span>▸ {hiddenCount}</span>
                    {rollupIssueCount > 0 && rollupWorstStatus && (
                      <>
                        <span className={`sorack-rollup-dot is-${rollupWorstStatus}`} />
                        <span>{rollupIssueCount}</span>
                      </>
                    )}
                  </>
                ) : (
                  <span>▾</span>
                )}
              </button>
            )}
          </span>
        )}
      </div>
      <div
        style={{
          fontSize: 14,
          fontWeight: 600,
          color: "var(--fg-1)",
          lineHeight: 1.2,
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        }}
      >
        {name}
      </div>
    </div>
  );
}
