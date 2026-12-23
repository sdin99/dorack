// Shared state and handlers for the git actions that need no form: pull,
// push, clone and adopt. Settings → Runbook and the runbook-screen GitInline
// bar both use this hook, so the two cannot drift. (Commit & Push lives in
// its own modal.)

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";
import { gitAdopt, gitClone, gitPull, gitPush } from "@/lib/data-source/api";
import { gitErrorText } from "./git-error";

export interface GitMessage { text: string; failed: boolean }
export interface GitActions {
  busy: boolean;
  message: GitMessage | null;
  pull: () => Promise<void>;
  push: () => Promise<void>;
  clone: () => Promise<void>;
  adopt: () => Promise<void>;
}

export function useGitActions(): GitActions {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<GitMessage | null>(null);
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
    // Good news can leave on its own. A failure says what to do next, so it
    // stays until the next attempt.
    if (!result.failed) fade.current = setTimeout(() => setMessage(null), 4000);
  };

  const pull = () => run(async () => {
    const r = await gitPull();
    return r.ok ? { text: t("git.pullOk"), failed: false } : { text: gitErrorText(t, r), failed: true };
  });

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

  return { busy, message, pull, push, clone, adopt };
}
