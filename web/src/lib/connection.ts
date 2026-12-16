import type { ApiEdge, ApiNode, TopologyPlan } from "./data-source/api";

export const relationTypes = ["depends", "mounts", "routes", "runs_on"];
export type EditSession = {
  nodeId: string;
  nodes: Record<string, ApiNode>;
  edge?: ApiEdge;
  targetId?: string;
  type?: string;
};
export type Connection = { sourceId: string; targetId: string; type: string; software: string[] };

function profiles(node: ApiNode) {
  return (node.meta.softwareSettings ?? {}) as Record<string, { edgeIds?: string[] } | null>;
}
export function assigned(node: ApiNode, id: string) {
  const settings = profiles(node);
  const installed = node.meta.software;
  const keys = Array.isArray(installed) ? installed : typeof installed === "string" ? [installed] : [];
  return [...new Set<string>([...keys, ...Object.keys(settings)])].filter(key => {
    const links = settings[key]?.edgeIds;
    return Array.isArray(links) && links.includes(id);
  });
}

// Use the reviewed inventory even if a poll completes while the editor is open.
// History carries only the touched ordered ID lists, never software credentials.
export function connectionPlan(nodes: Record<string, ApiNode>, edge: ApiEdge | undefined,
    edit: Connection | null): Extract<TopologyPlan, { kind: "edge" }> {
  const endpoints = ({ sourceId, targetId }: Pick<Connection, "sourceId" | "targetId">) => ({
    sourceId, targetId, sourceUid: nodes[sourceId].uid, targetUid: nodes[targetId].uid,
  });
  if (!edge && !edit) throw new Error("Missing connection");
  const target = edge && nodes[edge.targetId];
  const bindings = edge && target ? Object.fromEntries(assigned(target, edge.id)
    .map(key => [key, profiles(target)[key]!.edgeIds!])) : {};
  const snapshot = (key: string) => {
    const profile = profiles(nodes[edit!.targetId])[key];
    return profile ? profile.edgeIds ?? null : false;
  };
  return {
    kind: "edge", ...endpoints(edge ?? edit!), bindings,
    before: edge ? { id: edge.id, type: edge.type, createdAt: edge.createdAt, meta: edge.meta } : null,
    after: edit && { type: edit.type, meta: edge?.meta ?? {} },
    next: edit ? { ...endpoints(edit), software: Object.fromEntries(edit.software.map(key => [key, snapshot(key)])) } : undefined,
  };
}
