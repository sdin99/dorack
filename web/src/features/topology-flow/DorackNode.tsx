import { useState, type CSSProperties } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { useTranslation } from "react-i18next";
import { createPortal } from "react-dom";
import type { ApiNode } from "@/lib/data-source/api";
import { program } from "@/features/lab/node-detail-schema";
import { ProgramIcon } from "@/features/lab/CardGallery";
import { customOf, mcpNode } from "../../../../api/src/lib/custom-software";
import { effectiveNamespaceTier } from "@/lib/topology-collapse";
import { tagHue } from "@/lib/tag-color";
import { failureKeys, nodeTone } from "@/lib/node-status";
import { iconForType, kindLabelForType, type IconKind } from "@/lib/icon-map";
import { NodeIcon } from "@/components/icons/NodeIcon";
import "./DorackNode.css";

const HANDLE_STYLE = {
  width: 8,
  height: 8,
  background: "var(--border-strong)",
  border: "none",
};

export function DorackNode({ data, selected, preview }: Pick<NodeProps, "data" | "selected"> & { preview?: boolean }) {
  const { t } = useTranslation();
  const {
    name,
    kind,
    status,
    monitored,
    vertical,
    compactTree,
    isRoot,
    isLeaf,
    isDropTarget,
    isVirtual,
    iconKind: iconKindOverride,
    software = [],
    meta,
    tags = [],
    dimmed,
    maintenance,
    currentHealth,
    hasChildren,
    isCollapsed,
    hiddenCount = 0,
    rollupIssueCount = 0,
    rollupWorstStatus = null,
    rollupErrors = 0,
    onOpenIssues,
    onToggleCollapse,
  } = data as {
    name: string;
    kind: string;
    status: string;
    monitored?: boolean;
    vertical?: boolean;
    compactTree?: boolean;
    isRoot?: boolean;
    isLeaf?: boolean;
    isDropTarget?: boolean;
    isVirtual?: boolean;
    iconKind?: IconKind;
    software?: string[];
    meta?: ApiNode["meta"];
    tags?: string[];
    dimmed?: boolean;
    maintenance?: boolean;
    currentHealth?: ApiNode["currentHealth"];
    hasChildren?: boolean;
    isCollapsed?: boolean;
    hiddenCount?: number;
    rollupIssueCount?: number;
    rollupErrors?: number;
    onOpenIssues?: (filter: string) => void;
    rollupWorstStatus?: "err" | "warn" | null;
    onToggleCollapse?: () => void;
  };
  // The card keeps its type colour even when the icon belongs to another family.
  const tier = effectiveNamespaceTier({ kind, meta });
  const palette = iconForType(kind);
  const iconKind = iconKindOverride ?? palette;
  const kindLabel = kindLabelForType(kind);
  const tone = maintenance ? "maintenance" : nodeTone({ status, monitored });
  const statusText = t(`status.${tone}`);
  const issue = tone === "err" || tone === "warn";
  const softwareNames = software.map((id) => program({ meta }, id)?.name || id);
  const mcp = mcpNode(meta);
  const single = !mcp && software.length === 1 && customOf(meta, software[0]);
  // The mark is for hosts with a card, not for every processor with graphics.
  const typedBag = meta?.manual as { gpu?: unknown; engine?: unknown } | undefined;
  const foundBag = meta?.observed as { gpu?: string; gpus?: { integrated?: boolean }[]; engine?: string } | undefined;
  const gpu = String(typedBag?.gpu ?? "").trim() || (foundBag?.gpus?.some(g => !g.integrated) && foundBag.gpu) || "";
  // The type does not say which database it is.
  const engine = kind === "k8s_database" && [typedBag?.engine, foundBag?.engine].map(v => String(v ?? "").trim()).find(Boolean);
  const [tip, setTip] = useState<{ left: number; top?: number; bottom?: number } | null>(null);
  const failed = failureKeys(currentHealth);
  const failures = failed.map(id => id === "infra" ? t("nd.aspectInfra") : program({ meta }, id)?.name ?? id);
  const failureText = t(failed.includes("infra") ? "health.failedChecks" : "health.failedSoftware", { count: failed.length });

  const warnings = rollupIssueCount - rollupErrors;
  const filter = warnings && rollupErrors ? "issues" : rollupErrors ? "err" : "warn";
  const issueTitle = name + " · " + t("branch.fault", { err: rollupErrors, warn: warnings });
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
      className={`dorack-node-card${selected ? " is-selected" : ""}${isVirtual ? " is-virtual" : ""}${isDropTarget ? " is-drop-target" : ""}`}
      data-kind={kind}
      data-compact-tree={compactTree || undefined}
      data-palette={palette}
      data-tone={isVirtual ? "group" : tone}
      data-extra-failure={failures.length > 0 || undefined}
      style={{ opacity: dimmed ? 0.25 : 1 }}
    >
      {!preview && <>
        <Handle type="target" position={vertical ? Position.Top : Position.Left} style={{ ...HANDLE_STYLE, opacity: isRoot ? 0.25 : 1 }} />
        <Handle type="source" position={vertical ? Position.Bottom : compactTree && isRoot ? Position.Left : Position.Right} style={{ ...HANDLE_STYLE, opacity: isLeaf ? 0.25 : 1 }} />
      </>}

      <NodeIcon kind={iconKind} size={36} />
      <div className="dorack-node-copy">
        <div className="dorack-node-meta">
          <span className="dorack-node-kind">{kindLabel}</span>
          {tier && tier !== "workload" && <span className="node-tier dorack-node-truncate"
            title={t("nsTier." + tier)}>{t("nsTier." + tier)}</span>}
          {failures.length > 0 && <span className="dorack-extra-failure" role="img"
            aria-label={failureText + " · " + failures.join(", ")}
            onPointerEnter={e => {
              if (e.pointerType !== "mouse" || preview) return;
              const label = e.currentTarget;
              const rect = (label.closest(".dorack-node-card") ?? label).getBoundingClientRect();
              const left = Math.max(8, Math.min(label.getBoundingClientRect().left, window.innerWidth - 224));
              setTip(rect.bottom + 212 <= window.innerHeight || rect.top < 212
                ? { left, top: rect.bottom + 8 }
                : { left, bottom: window.innerHeight - rect.top + 8 });
            }}
            onPointerLeave={() => setTip(null)} onPointerDown={() => setTip(null)}>
            {failureText}
            {tip && createPortal(<div className="sw-failure-tip" role="tooltip" style={tip}>
              <strong>{failureText}</strong>{failures.slice(0, 7).map((label, i) => <div key={failed[i]}>{label}</div>)}
              {failures.length > 7 && <div>+{failures.length - 7}</div>}
            </div>, document.body)}
          </span>}
          {!failures.length && !!engine && <span className="dorack-node-software" title={engine}>
            <span className="dorack-node-truncate">{engine}</span></span>}
          {!failures.length && !!gpu && <span className="dorack-node-gpu" title={gpu}>GPU</span>}
          {!failures.length && (mcp || software.length > 0) && (
            <span className="dorack-node-software" title={softwareNames.join(", ") || undefined}>
              {single && <ProgramIcon icon={single.icon} size={13} />}
              <span className="dorack-node-truncate">{mcp ? mcp.tools === undefined ? "MCP" : t("mcpServer.card", { count: mcp.tools })
                : software.length === 1 ? softwareNames[0]
                : t("health.installed", { count: software.length })}</span>
            </span>
          )}
          {!failures.length && tags.length > 0 && (
            <span className="dorack-node-tags">
              {tags.slice(0, 3).map((tag) => (
                <span key={tag} className="tag-dot" style={{ "--tg-h": tagHue(tag) } as CSSProperties} title={tag} />
              ))}
            </span>
          )}
          {!isVirtual && (
            <span className="dorack-node-status" role="img" aria-label={statusText} title={statusText}>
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
        <div className="dorack-node-name dorack-node-truncate" title={name}
          data-short={(name ?? "").replace(/[^\x00-\x7f]|[MW]/g, "xx").length <= 12 || undefined}>{name}</div>
      </div>

      {/* Right-edge branch toggle: positioned outside the card on the outgoing
          horizontal branch stem so the card's 200×64 interior never shifts and
          never reads like a vertical accordion. */}
      {hasChildren && (
        <button
          type="button"
          className={
            `dorack-branch-toggle nodrag nopan` +
            ` ${isCollapsed ? "is-collapsed" : "is-expanded"}`
          }
          onClick={(e) => {
            e.stopPropagation();
            onToggleCollapse?.();
          }}
          title={collapseTitle}
          aria-label={collapseTitle}
          aria-expanded={!isCollapsed}
        >
          {isCollapsed ? <span>+{hiddenCount}</span> : <span aria-hidden="true">−</span>}
        </button>
      )}
      {isCollapsed && rollupIssueCount > 0 && onOpenIssues && (
        <button type="button" className={"dorack-branch-issues nodrag nopan has-" + rollupWorstStatus}
          onClick={e => { e.stopPropagation(); onOpenIssues(filter); }}
          title={issueTitle} aria-label={issueTitle}>
          <span>{t("branch." + filter + "Short", { defaultValue: t("branch." + filter) })}</span>
          <b>{" "}{rollupIssueCount}</b>
          <svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
            <path d="m6 3 5 5-5 5" fill="none" stroke="currentColor" strokeWidth="1.6" />
          </svg>
        </button>
      )}
    </div>
  );
}
