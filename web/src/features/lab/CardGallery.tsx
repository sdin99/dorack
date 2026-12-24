// The type picker and software catalog share the same icon rules.
import { NodeIcon } from "@/components/icons/NodeIcon";
import { SoftwareIcon, hasSoftwareIcon } from "@/components/icons/SoftwareIcon";
import { iconForType, type IconNode } from "@/lib/icon-map";
import { customOf, type CustomSoftware } from "../../../../api/src/lib/custom-software";
import { programApi } from "../../../../api/src/lib/program-apis";

const shapes = {
  code: "M8 6l-6 6 6 6M16 6l6 6-6 6M14 4l-4 16",
  layers: "M12 3l10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5",
  cpu: "M5 5h14v14H5zM9 9h6v6H9zM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3M19 9h3m-3 6h3",
  database: "M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0v12a8 3 0 0 0 16 0V6M4 12a8 3 0 0 0 16 0",
  cloud: "M6 19a5 5 0 0 1-1-9.9A7 7 0 0 1 18.5 10 4.5 4.5 0 0 1 18 19z",
  plug: "M9 2v6M15 2v6M5 8h14v3a7 7 0 0 1-14 0zM12 18v4",
  globe: "M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0h18M12 3c-5 4-5 14 0 18 5-4 5-14 0-18z",
};
export function ProgramIcon({ icon, size }: { icon: CustomSoftware["icon"]; size: number }) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <path d={shapes[icon]} />
  </svg>;
}

type GalleryMode = "infra" | "software";

// Only the current type inherits the node's custom shape. Other cards
// preview the default shape that a type change would restore.
export function CardIcon({ mode, id, size, currentNode, softwareNode }: {
  mode: GalleryMode;
  id: string;
  size: number;
  currentNode?: IconNode;
  softwareNode?: { meta: Record<string, unknown> };
}) {
  const custom = customOf(softwareNode?.meta, id);
  if (custom) return <ProgramIcon icon={custom.icon} size={size} />;
  if (mode === "software" && hasSoftwareIcon(id)) return <SoftwareIcon id={id} size={size} brand />;
  if (mode === "software" && programApi(id)) return <ProgramIcon icon="cpu" size={size} />;
  if (mode === "infra" && id === (currentNode?.type || currentNode?.kind)) {
    return <NodeIcon node={currentNode} size={size} />;
  }
  return <NodeIcon kind={iconForType(id)} size={size} />;
}
