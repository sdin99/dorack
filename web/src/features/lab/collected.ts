import type { ContainerView, NodeCreatePayload } from "@/lib/data-source/api";
import { slugify } from "@/lib/slug";
import { isContainerProbe } from "../../../../api/src/agents/policy";
import { softwareIds } from "./node-detail-schema";
import type { SoftwareNode } from "./software-settings";

// The node that already stands for a container of this host.
export const placedNode = (host: SoftwareNode, c: ContainerView, nodes: SoftwareNode[]) =>
  nodes.find(n => isContainerProbe(n.meta.probe) && n.meta.probe.hostUid === host.uid && n.meta.probe.container === c.name)
  ?? nodes.find(n => n.parentId === host.id && n.name.toLowerCase() === c.name.toLowerCase());

// Or it is the one container of a program that the host already lists.
export const asSoftware = (host: SoftwareNode, c: ContainerView, list: ContainerView[]) =>
  !!c.program && softwareIds(host).includes(c.program) && list.filter(other => other.program === c.program).length === 1;

export const containerSlug = (name: string) => slugify(name.replace(/[_.]+/g, "-")) || "container";

export const imageName = (c: ContainerView) => c.image?.replace(/:[^/:]*$/, "");

// Its host's agent already says how it is doing.
export const containerNode = (host: SoftwareNode, c: ContainerView, id: string): NodeCreatePayload => ({
  id, type: "container", name: c.name, parentId: host.id, status: "unknown", meta: {
    ...(c.program && { software: [c.program] }),
    probe: { type: "system", transport: "container", hostUid: host.uid, container: c.name },
  },
});
