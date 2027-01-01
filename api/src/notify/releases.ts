// The releases of Dorack on GitHub. Nothing is sent along but the request itself.

import { newer, type AppRelease } from "../agents/release.js";

const RELEASES = "https://api.github.com/repos/sdin99/dorack/releases?per_page=20", FILES = "https://github.com/sdin99/dorack/releases/download";
/** Not a build of a branch, and not a trial. */
export const isPlain = (version: string) => /^\d{1,5}(\.\d{1,5}){2}$/.test(version);

/** The newest release of the app. Those of the agent are in the same list. */
export function newestOf(list: unknown): AppRelease | null {
  let best: AppRelease | null = null;
  for (const one of Array.isArray(list) ? list : []) {
    const { tag_name: tag, draft, prerelease, published_at: publishedAt, assets } = (one ?? {}) as Record<string, unknown>;
    const version = typeof tag === "string" && tag.startsWith("v") ? tag.slice(1) : "";
    if (draft || prerelease || !isPlain(version) || typeof publishedAt !== "string" || Number.isNaN(Date.parse(publishedAt))) continue;
    if (!best || newer(version, best.version)) best = { version, publishedAt: new Date(publishedAt).toISOString(),
      ...(Array.isArray(assets) && assets.some(file => file?.name === "dorack-release.txt") && { signed: true as const }) };
  }
  return best;
}

async function get(url: string, accept: string) {
  const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(15_000), headers: { Accept: accept, "User-Agent": "Dorack (https://dorack.dev)" } });
  if (!response.ok) throw new Error("status " + response.status);
  return response;
}

/** What the image of a release is called for good. Its compose.yaml says so. */
export const digestIn = (compose: string, version: string) =>
  /^ {2}image: ghcr\.io\/sdin99\/dorack:([\d.]+)@(sha256:[0-9a-f]{64})$/m.exec(compose)?.slice(1).reduce((named, digest) => named === version ? digest : "") || undefined;

export async function lookUp(withDigest = false, url = RELEASES, files = FILES): Promise<AppRelease | null> {
  const found = newestOf(await (await get(url, "application/vnd.github+json")).json());
  if (!found || !withDigest) return found;
  // Without it the page still names the version.
  const digest = await get(`${files}/v${found.version}/compose.yaml`, "*/*").then(async file => digestIn(await file.text(), found.version), () => undefined);
  return digest ? { ...found, digest } : found;
}
