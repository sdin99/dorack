import type { ContainerView, NodeCreatePayload } from "@/lib/data-source/api";
import { slugify } from "@/lib/slug";
import { isContainerProbe } from "../../../../api/src/agents/policy";
import { softwareIds } from "./node-detail-schema";
import type { DatabaseView, SoftwareNode } from "./software-settings";

// The node that already stands for a container of this host.
export const placedNode = (host: SoftwareNode, c: ContainerView, nodes: SoftwareNode[]) =>
  nodes.find(n => isContainerProbe(n.meta.probe) && n.meta.probe.hostUid === host.uid && n.meta.probe.container === c.name)
  ?? nodes.find(n => n.parentId === host.id && n.name.toLowerCase() === c.name.toLowerCase());

// Or it is the one container of a program that the host already lists.
export const asSoftware = (host: SoftwareNode, c: ContainerView, list: ContainerView[]) =>
  !!c.program && softwareIds(host).includes(c.program) && list.filter(other => other.program === c.program).length === 1;

export const containerSlug = (name: string) => slugify(name.replace(/[_.]+/g, "-")) || "container";

// The database clusters of this namespace that no node is checking yet.
const inNamespace = (node: SoftwareNode) => node.meta.probe?.namespace || node.name;
export const foundDatabases = (parent: SoftwareNode, nodes: SoftwareNode[]) =>
  (parent.meta.probe?.type === "k8s" && parent.meta.observed?.k8s?.databases?.items || []).filter(d =>
    !nodes.some(({ meta: { probe }, name }) => probe?.type === "k8s" && (probe.namespace || name) === inNamespace(parent) && probe[d.operator] === d.name));

// Its namespace's check found it, so its own can start at once.
export const databaseNode = (parent: SoftwareNode, d: DatabaseView, id: string): NodeCreatePayload => ({
  id, type: "k8s_database", name: d.name, parentId: parent.id, status: "unknown",
  meta: { probe: { type: "k8s", namespace: inNamespace(parent), [d.operator]: d.name } },
});

export const imageName = (c: ContainerView) => c.image?.replace(/:[^/:]*$/, "");

// Its host's agent already says how it is doing.
export const containerNode = (host: SoftwareNode, c: ContainerView, id: string): NodeCreatePayload => ({
  id, type: "container", name: c.name, parentId: host.id, status: "unknown", meta: {
    ...(c.program && { software: [c.program] }),
    probe: { type: "system", transport: "container", hostUid: host.uid, container: c.name },
  },
});
