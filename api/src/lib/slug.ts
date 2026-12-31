import { romanize } from "./romanize.js";

/** At most so long, and not in the middle of a word if there is another way. */
function cut(slug: string, most: number) {
  if (slug.length <= most) return slug;
  const end = slug.lastIndexOf("-", most);
  return slug.slice(0, end > most / 2 ? end : most).replace(/-+$/, "");
}

// ASCII slug for node ids. Korean is written in Latin letters and other
// non-ascii is left out, since ids flow through URLs and DB primary keys:
// keep them stable and portable. Empty result means the caller should pick
// a fallback. Leaves room for a number within what a node id may have.
export function slugify(s: string): string {
  return cut(romanize(s)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, ""), 100);
}

/** The id of a runbook, which is also the name of its file. */
export const titleSlug = (title: string) => cut(romanize(title).toLowerCase()
  .normalize("NFKD")
  .replace(/[\u0300-\u036f]/g, "")
  .replace(/[^a-z0-9]+/g, "-")
  .replace(/^-+|-+$/g, ""), 80) || "untitled";

// First-fit unique id derived from `base`: returns base, or base-1,
// base-2, … until one is unused. `taken` is the set/array of existing
// ids to avoid.
export function uniqueSlug(base: string, taken: { has?: (k: string) => boolean; includes?: (k: string) => boolean }): string {
  const exists = (id: string) =>
    typeof (taken as any).has === "function"
      ? (taken as any).has(id)
      : (taken as any).includes(id);
  if (!exists(base)) return base;
  let i = 1;
  while (exists(`${base}-${i}`)) i++;
  return `${base}-${i}`;
}
