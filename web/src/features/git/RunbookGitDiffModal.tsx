// Working-tree-vs-HEAD diff for a single runbook. Server returns the
// raw `{head, working}` strings; DiffLines renders them like every other
// comparison in the app.
//
// base = HEAD (last commit), head = working tree (current disk). `-`
// lines are what HEAD has and would disappear if HEAD were rewritten to
// match disk; `+` lines are what disk has on top of HEAD.

import { useEffect } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { fetchRunbookGitDiff } from "@/lib/data-source/api";
import { DiffLines } from "./DiffLines";

export function RunbookGitDiffModal({
  runbookId,
  title,
  onClose,
}: {
  runbookId: string;
  title: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const q = useQuery({
    queryKey: ["git-diff", runbookId],
    queryFn: () => fetchRunbookGitDiff(runbookId),
    // The modal is short-lived; refetch on open to capture any in-flight
    // chokidar churn, but skip the noisy background polling.
    staleTime: 0,
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopImmediatePropagation(); onClose(); }
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true } as any);
  }, [onClose]);

  return createPortal(
    <div className="rb-diff-overlay" onClick={onClose}>
      <div
        className="rb-diff-panel"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <div className="rb-diff-head">
          <span className="rb-diff-title">{title}</span>
          <button
            className="rb-diff-close"
            onClick={onClose}
            aria-label={t("action.close")}
            title={t("action.close")}
          >✕</button>
        </div>
        <div className="rb-diff-body">
          {q.isLoading ? (
            <div className="rb-diff-empty">…</div>
          ) : q.isError ? (
            <div className="rb-diff-empty">{String((q.error as any)?.message ?? q.error)}</div>
          ) : (
            <DiffLines from={q.data?.head ?? ""} to={q.data?.working ?? ""} empty={t("runbook.conflict.diffEmpty")} />
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
