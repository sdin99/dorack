// The repository that a cluster is deployed from. A workflow there looks for new
// releases and opens a pull request (packaging/update-overlay). Dorack only keeps
// where that is, for its links. It has no token, and never asks GitHub about it.
// Pure, and shared with the web app.

export interface Overlay {
  /** owner/name on GitHub. */
  repo: string;
  /** Empty when the workflow has to find it. */
  path: string;
}

/** What somebody typed or copied from the address bar, or which of the two is wrong. */
export function overlayOf(repo: unknown, path: unknown): Overlay | "repo" | "path" {
  const [, owner, name] = typeof repo === "string" && /^(?:(?:https?:\/\/)?(?:www\.)?github\.com\/|git@github\.com:)?([a-z\d](?:[a-z\d-]{0,38}))\/([\w.-]{1,100}?)(?:\.git)?\/?$/i.exec(repo.trim()) || [];
  if (!owner || !name || /^\.+$/.test(name)) return "repo";
  const folder = typeof path === "string" ? path.trim().replace(/^(?:\.?\/)+|\/+$/g, "").replace(/^\.$/, "") : null;
  // It goes into a YAML file as it is.
  if (folder === null || folder.length > 200 || folder && !folder.split("/").every(part => /^[\w.-]+$/.test(part) && !/^\.+$|^-/.test(part))) return "path";
  return { repo: `${owner}/${name}`, path: folder };
}

export const WORKFLOW = ".github/workflows/dorack-update.yml";
// The same commit as in our own workflows. scripts/test-notify.mjs compares them.
export const CHECKOUT = "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1";

/** The file for that repository. The action is named by its commit, so nobody can put another one in its place. */
export function workflowFor({ repo, path }: Overlay, version: string, commit: string | null) {
  // Not every installation at the same minute.
  const spread = [...`${repo}/${path}`].reduce((sum, one) => (sum * 31 + one.codePointAt(0)!) % 86_400, 7);
  return `name: Update Dorack
on:
  schedule:
    - cron: "${1 + spread % 59} ${Math.floor(spread / 3600)} * * *"
  workflow_dispatch:
permissions:
  contents: write
  pull-requests: write
jobs:
  update:
    runs-on: ubuntu-latest
    steps:
      - uses: ${CHECKOUT}
        with:
          persist-credentials: false
      - uses: sdin99/dorack/packaging/update-overlay@${commit ? `${commit} # v${version}` : "v" + version}
${path ? `        with:\n          overlay: "${path}"\n` : ""}`;
}

const at = ({ repo }: Overlay) => "https://github.com/" + repo;
export const overlayLinks = (overlay: Overlay, version: string) => ({
  repo: at(overlay),
  pulls: `${at(overlay)}/pulls?q=${encodeURIComponent(`is:pr is:open in:title "Update Dorack to ${version}"`)}`,
  runs: `${at(overlay)}/actions/workflows/${WORKFLOW.split("/").at(-1)}`,
  settings: at(overlay) + "/settings/actions",
});
