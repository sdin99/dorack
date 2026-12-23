// The server names what went wrong with a code; the wording lives here, with
// the other translations. A failure without a code keeps its original text.
import type { TFunction } from "i18next";
import type { GitFailure } from "@/lib/data-source/api";

export function gitErrorText(t: TFunction, { reason, code, branches }: Omit<GitFailure, "ok">): string {
  if (!code) return reason;
  const text = t(`git.error.${code}`, { reason });
  return branches?.length ? `${text} ${t("git.error.branchesFound", { names: branches.join(", ") })}` : text;
}
