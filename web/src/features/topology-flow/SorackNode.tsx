import type { CSSProperties } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { useTranslation } from "react-i18next";
import { SoftwareIcon, hasSoftwareIcon } from "@/components/icons/SoftwareIcon";
import { SOFTWARE } from "@/features/lab/node-detail-schema";
import { tagHue } from "@/lib/tag-color";
import { nodeTone } from "@/lib/node-status";
import { iconForType, kindLabelForType, type IconKind } from "@/lib/icon-map";
import { NodeIcon } from "@/components/icons/NodeIcon";
import "./SorackNode.css";

const HANDLE_STYLE = {
  width: 8,
  height: 8,
  background: "var(--border-strong)",
  border: "none",
};

export function SorackNode({ data, selected, preview }: Pick<NodeProps, "data" | "selected"> & { preview?: boolean }) {
  const { t } = useTranslation();
  const {
    name,
    kind,
    status,
    monitored,
    isRoot,
    isLeaf,
    isDropTarget,
    isVirtual,
    iconKind: iconKindOverride,
    software = [],
    tags = [],
    dimmed,
    maintenance,
    extraFailures = [],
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
    isVirtual?: boolean;
    iconKind?: IconKind;
    software?: string[];
    tags?: string[];
    dimmed?: boolean;
    maintenance?: boolean;
    extraFailures?: string[];
    hasChildren?: boolean;
    isCollapsed?: boolean;
    hiddenCount?: number;
    rollupIssueCount?: number;
    rollupWorstStatus?: "err" | "warn" | null;
    onToggleCollapse?: () => void;
  };
  // The card keeps its type colour even when the icon belongs to another family.
  const palette = iconForType(kind);
  const iconKind = iconKindOverride ?? palette;
  const kindLabel = kindLabelForType(kind);
  const tone = maintenance ? "maintenance" : nodeTone({ status, monitored });
  const statusText = t(`status.${tone}`);
  const issue = tone === "err" || tone === "warn";
  const softwareNames = software.map((id) => SOFTWARE[id]?.name || id);
  const failures = extraFailures.map(id => id === "infra" ? t("nd.aspectInfra") : SOFTWARE[id]?.name ?? id);
  const failureText = t("health.extra", { count: failures.length, names: failures.join(", ") });
  const compact = issue && tags.length >= 2;
  const logoCount = compact ? 1 : 2;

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
      className={`sorack-node-card${selected ? " is-selected" : ""}${isVirtual ? " is-virtual" : ""}${isDropTarget ? " is-drop-target" : ""}`}
      data-kind={kind}
      data-palette={palette}
      data-tone={tone}
      data-extra-failure={failures.length > 0 || undefined}
      style={{ opacity: dimmed ? 0.25 : 1 }}
    >
      {!preview && <>
        <Handle type="target" position={Position.Left} style={{ ...HANDLE_STYLE, opacity: isRoot ? 0.25 : 1 }} />
        <Handle type="source" position={Position.Right} style={{ ...HANDLE_STYLE, opacity: isLeaf ? 0.25 : 1 }} />
      </>}

      <NodeIcon kind={iconKind} size={36} />
      <div className="sorack-node-copy">
        <div className="sorack-node-meta">
          <span className="sorack-node-kind">{kindLabel}</span>
          {failures.length > 0 && <span className="sorack-extra-failure" role="img" title={failureText} aria-label={failureText}>
            <span className="sorack-node-truncate">{failures[0]}</span>
            {failures.length > 1 ? "+" + (failures.length - 1) : t("health.fault")}
          </span>}
          {!failures.length && software.length > 0 && (
            <span className="sorack-node-software" title={softwareNames.join(", ")}>
              {software.length === 1 && !compact ? (
                <span className="sorack-node-truncate">{softwareNames[0]}</span>
              ) : (
                <>
                  {software.slice(0, logoCount).map((id, i) => (
                    <span key={id} title={softwareNames[i]}>
                      {hasSoftwareIcon(id) ? <SoftwareIcon id={id} size={12} /> : softwareNames[i].charAt(0).toUpperCase()}
                    </span>
                  ))}
                  {software.length > logoCount && <span>+{software.length - logoCount}</span>}
                </>
              )}
            </span>
          )}
          {!failures.length && tags.length > 0 && (
            <span className="sorack-node-tags">
              {tags.slice(0, 3).map((tag) => (
                <span key={tag} className="tag-dot" style={{ "--tg-h": tagHue(tag) } as CSSProperties} title={tag} />
              ))}
            </span>
          )}
          {(!isVirtual || issue) && (
            <span className="sorack-node-status" role="img" aria-label={statusText} title={statusText}>
              {issue && (
                <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                  {tone === "warn" ? (
                    <path d="M7 2a1.15 1.15 0 0 1 2 0l6 11a1 1 0 0 1-1 1.5H2A1 1 0 0 1 1 13Z" />
                  ) : (
                    <circle cx="8" cy="8" r="7.5" />
                  )}
                  <path d="M8 5v4m0 2.5v.1" stroke="var(--card-bg)" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
              )}
            </span>
          )}
        </div>
        <div className="sorack-node-name sorack-node-truncate" title={name}>{name}</div>
      </div>

      {/* Right-edge branch toggle: positioned outside the card on the outgoing
          horizontal branch stem so the card's 200×64 interior never shifts and
          never reads like a vertical accordion. */}
      {hasChildren && (
        <button
          type="button"
          className={
            `sorack-branch-toggle nodrag nopan` +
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
              <span>+{hiddenCount}</span>
              {rollupIssueCount > 0 && rollupWorstStatus && (
                <>
                  <span className={`sorack-rollup-dot is-${rollupWorstStatus}`} />
                  <span>{rollupIssueCount}</span>
                </>
              )}
            </>
          ) : (
            <span aria-hidden="true">−</span>
          )}
        </button>
      )}
    </div>
  );
}
