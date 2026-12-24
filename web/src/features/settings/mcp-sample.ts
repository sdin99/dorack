// Isolated examples for the settings walkthrough. No real inventory, credentials or I/O.
export const day = 86_400_000;
export const reviewTime = 600_000;
export const statuses = ["ok", "warn", "err", "unknown", "unmonitored", "maintenance"] as const;
export const nodes = {
  "core-api": "ok", cache: "ok", worker: "warn", database: "ok",
  gateway: "ok", metrics: "unmonitored", services: "ok", monitoring: "ok",
} as const;
export type Target = keyof typeof nodes;
export const targets = Object.keys(nodes) as Target[];
export const keys: { name: string; ids: Target[] }[] = [
  { name: "daily-report", ids: ["database", "metrics"] },
  { name: "health-check", ids: ["gateway", "monitoring"] },
];

export interface Example {
  id: number;
  name: string;
  device: string;
  fingerprint: string;
  ids: Target[];
  expires: number;
  paused?: boolean;
  revoked?: boolean;
  lastRead?: number;
}

// Deterministic sample strings, never used as certificate identifiers.
export function fingerprint(index: number) {
  return ["793E4C21", "5062BC43", "0F1D924C", "9A72E15F", "F801A6BE", "A31219CD",
    "0A922A4B", (0x730bcf12 + index).toString(16).toUpperCase()].join(" ");
}

export function samples(now: number, label: (key: string) => string): Example[] {
  return [
    { id: 1, name: label("morning"), device: label("laptop"), fingerprint: fingerprint(1),
      ids: ["gateway", "metrics", "services", "monitoring"], expires: now + 7 * day, lastRead: now - 19 * 60_000 },
    { id: 2, name: label("weekly"), device: label("desktop"), fingerprint: fingerprint(2),
      ids: ["services", "monitoring"], expires: now + day, lastRead: now - day },
    { id: 3, name: label("old"), device: label("test"), fingerprint: fingerprint(3),
      ids: ["cache"], expires: now - 3 * day, lastRead: now - 4 * day },
  ];
}

export function status(row: Example, now: number) {
  return row.revoked ? "revoked" : row.expires <= now ? "expired" : row.paused ? "paused" : "active";
}

export function overlap(ids: Target[], rows: Example[], now: number, except?: number) {
  const grants = rows.filter(row => row.id !== except && !row.revoked && row.expires > now);
  const count = (items: { ids: Target[] }[]) => ids.filter(id => items.some(item => item.ids.includes(id))).length;
  return { connections: count(grants), restricted: count(keys) };
}
