// A Proxmox check takes the token of this server to the address of the node, or
// to one of its own, and asks there for a node by name. Whoever says where that is
// could have it sent to themselves. So only an admin does. Every other check carries nothing.
import type { Role } from "./access.js";

type Meta = { manual?: { ip?: unknown }; probe?: unknown; softwareProbes?: unknown } | null | undefined;
const placesOf = (meta: Meta) => new Set([meta?.probe, ...Object.values((meta?.softwareProbes ?? {}) as object)]
  .filter((one): one is { host?: unknown; node?: unknown } => (one as { type?: unknown } | null)?.type === "proxmox")
  .map(one => JSON.stringify([one.host || meta?.manual?.ip || "", one.node ?? ""])));

export function sendsTokenElsewhere(role: Role, before: unknown, after: unknown) {
  if (role === "admin") return false;
  const known = placesOf(before as Meta);
  return [...placesOf(after as Meta)].some(place => !known.has(place));
}
export const ADMIN_ONLY = { error: "admin_only" } as const;
