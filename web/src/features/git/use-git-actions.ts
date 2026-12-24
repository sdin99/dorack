// Shared state and handlers for the git actions that need no form: pull,
// push, clone and adopt. Settings → Runbook and the runbook-screen GitInline
// bar both use this hook, so the two cannot drift. (Commit & Push lives in
// its own modal.)

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { gitAdopt, gitClone, gitPull, gitPush, type GitKeep, type GitOverlap } from "@/lib/data-source/api";
import { useDorack } from "@/lib/data-source/DorackData";
import { gitErrorText } from "./git-error";

// `stay`: good news that still asks for something, so it does not fade.
export interface GitMessage { text: string; failed: boolean; stay?: boolean }
export interface GitActions {
  busy: boolean;
  message: GitMessage | null;
  pull: () => Promise<void>;
  // Set while a pull waits for a choice; `keep` answers and pulls again.
  overlap: { at: string; files: GitOverlap[] } | null;
  keep: (sides: GitKeep["files"]) => Promise<void>;
  dismissOverlap: () => void;
  push: () => Promise<void>;
  clone: () => Promise<void>;
  adopt: () => Promise<void>;
}

export function useGitActions(): GitActions {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<GitMessage | null>(null);
  const [overlap, setOverlap] = useState<GitActions["overlap"]>(null);
  const { RUNBOOKS } = useDorack();
  const fade = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(fade.current), []);

  const run = async (action: () => Promise<GitMessage>) => {
    clearTimeout(fade.current);
    setBusy(true);
    setMessage(null);
    let result: GitMessage;
    try {
      result = await action();
    } catch (ex: any) {
      result = { text: String(ex?.message ?? ex), failed: true };
    }
    setMessage(result);
    setBusy(false);
    qc.invalidateQueries({ queryKey: ["git-status"] });
    qc.invalidateQueries({ queryKey: ["git-branches"] });
    qc.invalidateQueries({ queryKey: ["git-diff"] });
    // Good news can leave on its own. A failure says what to do next, so it
    // stays until the next attempt.
    if (!result.failed && !result.stay) fade.current = setTimeout(() => setMessage(null), 4000);
  };

  const pullWith = (answer?: GitKeep) => run(async () => {
    const r = await gitPull(answer);
    setOverlap(!r.ok && r.overlaps && r.at ? { at: r.at, files: r.overlaps } : null);
    if (!r.ok) return { text: gitErrorText(t, r), failed: true };
    if (!r.merged) return { text: t("git.pullOk"), failed: false };
    // Lines from both sides fitted together, but only a reader can tell
    // whether the procedure still makes sense.
    const names = (r.combined ?? []).map(p => p.replace(/\.md$/, "")).map(id => RUNBOOKS[id]?.title ?? id).join(", ");
    return { text: t("git.pullMerged") + (names && " " + t("git.pullCombined", { names })), failed: false, stay: true };
  });
  const pull = () => pullWith();
  const keep = (files: GitKeep["files"]) => overlap ? pullWith({ at: overlap.at, files }) : Promise.resolve();
  const dismissOverlap = () => setOverlap(null);

  const push = () => run(async () => {
    const r = await gitPush();
    return r.ok ? { text: t("git.pushOk"), failed: false } : { text: gitErrorText(t, r), failed: true };
  });

  const clone = () => run(async () => {
    const r = await gitClone();
    return r.ok ? { text: t("git.cloneOk"), failed: false } : { text: gitErrorText(t, r), failed: true };
  });

  const adopt = () => run(async () => {
    const r = await gitAdopt();
    if (r.ok) return { text: t("git.adoptOk", { count: r.filesCommitted }), failed: false };
    // Name the files. "Conflict" on its own leaves the user to go and find
    // out which, and they cannot see the remote from here.
    if (r.conflicts?.length) return { text: t("git.adoptConflict", { files: r.conflicts.join(", ") }), failed: true };
    return { text: gitErrorText(t, r), failed: true };
  });

  return { busy, message, pull, overlap, keep, dismissOverlap, push, clone, adopt };
}
