// Shared status enum + a tiny localStorage-backed override layer for
// per-node description edits. The rest of the legacy mock fixtures that
// used to live here have been removed — live data flows through SorackData
// (api-backed) instead.
//
// Overrides are kept client-side for now: simple, no migration, and edits
// survive page reloads. Moves to the DB when per-user description history
// lands.

export const STATUS = { OK: "ok", WARN: "warn", ERR: "err" } as const;

const OVERRIDE_LS_KEY = "sorack-overrides-v1";
type OverrideBag = Record<string, Record<string, string | null>>;

function loadAll(): OverrideBag | null {
  try {
    const bag = JSON.parse(localStorage.getItem(OVERRIDE_LS_KEY) || "{}");
    return bag && typeof bag === "object" && !Array.isArray(bag) ? bag : null;
  } catch { return null; }
}

export function getOverride(nodeId: string, key: string): string | null | undefined {
  const value = loadAll()?.[nodeId]?.[key];
  return typeof value === "string" ? value : undefined;
}

export function setOverride(nodeId: string, key: string, value: string | null): boolean {
  const bag = loadAll();
  if (!bag) return false;
  const node = Object.hasOwn(bag, nodeId) ? bag[nodeId] : {};
  if (!node || typeof node !== "object" || Array.isArray(node)) return false;
  if (value === null) delete node[key];
  else node[key] = value;
  if (Object.keys(node).length === 0) delete bag[nodeId];
  else bag[nodeId] = node;
  try {
    localStorage.setItem(OVERRIDE_LS_KEY, JSON.stringify(bag));
    return true;
  } catch { return false; }
}
