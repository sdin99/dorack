// The example company on the landing page: 40 nodes, where each one runs, and
// what it needs besides that. The names are made up.
export interface Node {
  id: string;
  /** 0 network, 1 host, 2 VM, 3 service. */
  floor: number;
  /** The node it runs on or sits behind. */
  parent?: string;
  needs: string[];
}

const node = (floor: number, parent: string | undefined, id: string, ...needs: string[]): Node => ({ id, floor, parent, needs });

export const nodes: Node[] = [
  node(0, undefined, "fw-01"),
  node(0, "fw-01", "core-sw-01"),

  // In the order they stand on their floor.
  ...["pve-01", "pve-02", "san-01", "pve-03", "pve-04", "pve-05", "pve-06", "backup-01"].map((id) => node(1, "core-sw-01", id)),

  node(2, "pve-01", "app-01"),
  node(2, "pve-01", "db-order-01", "san-01"),
  node(2, "pve-01", "redis-01"),
  node(2, "pve-02", "app-02"),
  node(2, "pve-02", "db-member-01", "san-01"),
  node(2, "pve-03", "app-03"),
  node(2, "pve-03", "mq-01"),
  node(2, "pve-04", "app-04"),
  node(2, "pve-04", "log-01", "san-01"),
  node(2, "pve-05", "dns-01"),
  node(2, "pve-05", "ldap-01"),
  node(2, "pve-05", "gitlab-01"),
  node(2, "pve-06", "mon-01"),
  node(2, "pve-06", "vpn-01"),

  node(3, "app-01", "shop-web", "order-api", "member-api"),
  node(3, "app-01", "order-api", "db-order-01"),
  node(3, "app-01", "pay-api", "db-order-01"),
  node(3, "app-01", "cart-api", "redis-01"),
  node(3, "app-02", "admin-web", "member-api"),
  node(3, "app-02", "member-api", "db-member-01"),
  node(3, "app-02", "coupon-api", "db-member-01"),
  node(3, "app-03", "stock-api", "db-order-01"),
  node(3, "app-03", "search-api"),
  node(3, "app-03", "notify-worker", "mq-01"),
  node(3, "app-04", "cms-web"),
  node(3, "app-04", "report-api", "db-order-01"),
  node(3, "app-04", "image-api"),
  node(3, "mon-01", "grafana"),
  node(3, "mon-01", "alertmanager"),
  node(3, "gitlab-01", "wiki"),
];

/** The node that is down when the page opens. */
export const first = "san-01";
