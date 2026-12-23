// Inline git status + actions, designed for the runbook-screen header.
// Compact enough to sit in the fs-head row next to the back button and
// title; hidden entirely when git mode is off so non-git users don't see
// a stub bar.
//
// Three pieces, left → right:
//   - status pill  : clean / dirty N / ↑N ↓N / ⚠  (same tones as the
//                    topbar GitBadge so they read as the same control)
//   - Pull         : disabled when behind === 0, swaps to "pulling…"
//                    while in-flight, surfaces failures as a transient
//                    hint below
//   - Commit & Push: opens the shared modal. When everything is committed
//                    but an earlier push failed, it becomes Push. While
//                    the remote is ahead a push cannot succeed: Pull
//                    merges first
//
// Status query is shared with the topbar via the ["git-status"] cache
// entry, so a successful pull/commit-push from either spot updates both
// in the same React Query invalidate.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useSorack } from "@/lib/data-source/SorackData";
import { CommitPushModal } from "./CommitPushModal";
import { gitErrorText } from "./git-error";
import { OverlapDialog } from "./OverlapDialog";
import { useGitActions } from "./use-git-actions";

export function GitInline() {
  const { t } = useTranslation();
  const { gitStatus } = useSorack();
  const { busy, message, pull, push, overlap, keep, dismissOverlap } = useGitActions();
  const [commitOpen, setCommitOpen] = useState(false);

  if (!gitStatus || !gitStatus.configured) return null;

  const dirty = gitStatus.dirty ?? 0;
  const ahead = gitStatus.ahead ?? 0;
  const behind = gitStatus.behind ?? 0;
  const hasError = Boolean(gitStatus.error);
  const pushOnly = dirty === 0 && ahead > 0;
  const isClean = !hasError && dirty === 0 && ahead === 0 && behind === 0;
  const tone =
    hasError ? "err" :
    dirty > 0 ? "warn" :
    (ahead > 0 || behind > 0) ? "accent" :
    "clean";

  const statusText =
    hasError ? "⚠" :
    isClean ? t("git.clean") :
    [
      dirty > 0 && t("git.dirtyN", { count: dirty }),
      ahead > 0 && `↑${ahead}`,
      behind > 0 && `↓${behind}`,
    ].filter(Boolean).join(" · ");

  return (
    <>
      <div className="git-inline" role="group" aria-label="git">
        <span
          className={`git-inline-pill git-inline-pill--${tone}`}
          title={hasError ? gitErrorText(t, { reason: gitStatus.error!, code: gitStatus.errorCode }) : statusText}
        >{statusText}</span>
        <button
          type="button"
          className="git-inline-btn"
          onClick={pull}
          disabled={busy || !gitStatus.repo || dirty > 0}
          title={dirty > 0 ? t("git.pullBlockedDirty") : t("git.pull")}
        >{busy ? "…" : t("git.pull")}</button>
        <button
          type="button"
          className="git-inline-btn git-inline-btn--primary"
          onClick={pushOnly ? push : () => setCommitOpen(true)}
          disabled={busy || (dirty === 0 && (!pushOnly || behind > 0))}
          title={pushOnly && behind > 0 ? t("git.pullFirst") : undefined}
        >{t(pushOnly ? "git.push" : "git.commitAndPush")}</button>
        {message && <span className={`git-inline-msg ${message.failed ? "git-inline-msg--err" : ""}`}
          role={message.failed ? "alert" : "status"} title={message.text}>{message.text}</span>}
      </div>
      {commitOpen && <CommitPushModal onClose={() => setCommitOpen(false)} />}
      {overlap && <OverlapDialog key={overlap.at} files={overlap.files} busy={busy} onKeep={keep} onClose={dismissOverlap} />}
    </>
  );
}
