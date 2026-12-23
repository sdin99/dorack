// Both sides changed the same part of a runbook, so a pull stopped to ask
// which version stays. The other one is still in the Git history.
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Modal } from "@/features/lab/RunbookControls";
import type { GitKeep, GitOverlap } from "@/lib/data-source/api";
import { useSorack } from "@/lib/data-source/SorackData";
import { DiffLines } from "./DiffLines";

export function OverlapDialog({ files, busy, onKeep, onClose }: {
  files: GitOverlap[]; busy: boolean; onKeep: (sides: GitKeep["files"]) => void; onClose: () => void;
}) {
  const { t } = useTranslation();
  const { RUNBOOKS } = useSorack();
  const [sides, setSides] = useState<GitKeep["files"]>({});
  return <Modal title={t("git.overlap.title")} onCancel={onClose} wide>
    <p className="git-overlap-hint">{t("git.overlap.hint")}</p>
    <div className="git-overlap-list">
      {files.map(file => <fieldset className="git-overlap" key={file.path}>
        <legend>{RUNBOOKS[file.path.replace(/\.md$/, "")]?.title ?? file.path}</legend>
        {(["here", "remote"] as const).map(side => <label key={side}>
          <input type="radio" name={file.path} checked={sides[file.path] === side}
            onChange={() => setSides(prev => ({ ...prev, [file.path]: side }))} />
          {t(`git.overlap.${side}${file[side] === null ? "Deleted" : ""}`)}
        </label>)}
        {file.here != null && file.remote != null && <details open={files.length === 1}>
          <summary>{t("git.overlap.compare")}</summary>
          <div className="rb-diff-body"><DiffLines from={file.here} to={file.remote} empty={t("runbook.conflict.diffEmpty")} /></div>
        </details>}
      </fieldset>)}
    </div>
    <footer>
      <button className="rw-btn" onClick={onClose}>{t("action.cancel")}</button>
      <button className="rw-btn rw-primary" disabled={busy || files.some(f => !sides[f.path])}
        onClick={() => onKeep(sides)}>{busy ? "…" : t("git.overlap.apply")}</button>
    </footer>
  </Modal>;
}
