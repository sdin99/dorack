// The type picker and software catalog share the same icon rules.
import { NodeIcon } from "@/components/icons/NodeIcon";
import { SoftwareIcon, hasSoftwareIcon } from "@/components/icons/SoftwareIcon";
import { iconForType, type IconNode } from "@/lib/icon-map";

type GalleryMode = "infra" | "software";

// Only the current type inherits the node's custom shape. Other cards
// preview the default shape that a type change would restore.
export function CardIcon({ mode, id, size, currentNode }: {
  mode: GalleryMode;
  id: string;
  size: number;
  currentNode?: IconNode;
}) {
  if (mode === "software" && hasSoftwareIcon(id)) return <SoftwareIcon id={id} size={size} brand />;
  if (mode === "infra" && id === (currentNode?.type || currentNode?.kind)) {
    return <NodeIcon node={currentNode} size={size} />;
  }
  return <NodeIcon kind={iconForType(id)} size={size} />;
}
