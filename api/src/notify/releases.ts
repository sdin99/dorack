// The releases of Dorack on GitHub. Nothing is sent along but the request itself.

import { newer, type AppRelease } from "../agents/release.js";

const RELEASES = "https://api.github.com/repos/sdin99/dorack/releases?per_page=20";
/** Not a build of a branch, and not a trial. */
export const isPlain = (version: string) => /^\d{1,5}(\.\d{1,5}){2}$/.test(version);

/** The newest release of the app. Those of the agent are in the same list. */
export function newestOf(list: unknown): AppRelease | null {
  let best: AppRelease | null = null;
  for (const one of Array.isArray(list) ? list : []) {
    const { tag_name: tag, draft, prerelease, published_at: publishedAt } = (one ?? {}) as Record<string, unknown>;
    const version = typeof tag === "string" && tag.startsWith("v") ? tag.slice(1) : "";
    if (draft || prerelease || !isPlain(version) || typeof publishedAt !== "string" || Number.isNaN(Date.parse(publishedAt))) continue;
    if (!best || newer(version, best.version)) best = { version, publishedAt: new Date(publishedAt).toISOString() };
  }
  return best;
}

export async function lookUp(url = RELEASES): Promise<AppRelease | null> {
  const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(15_000), headers: { Accept: "application/vnd.github+json", "User-Agent": "Dorack (https://dorack.dev)" } });
  if (!response.ok) throw new Error("status " + response.status);
  return newestOf(await response.json());
}
