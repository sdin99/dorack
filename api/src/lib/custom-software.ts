// Pure catalog rules used by both editors and the inventory API.
export const customIcons = ["code", "layers", "cpu", "database", "cloud", "globe"] as const;
export type CustomSoftware = { name: string; version: string; icon: typeof customIcons[number] };
export const customId = (id: string) => /^custom-[a-f0-9]{32}$/.test(id);
export const customAllowed = (type: string) =>
  ["host", "vm", "container", "ct", "k8s_service", "svc", "hosted_app"].includes(type);

export function validCustom(value: unknown): value is CustomSoftware {
  const c = value as CustomSoftware;
  return !!c && typeof c.name === "string" && c.name.length > 0 && c.name.length <= 80 &&
    c.name === c.name.trim() && typeof c.version === "string" && c.version.length <= 64 &&
    !/[\u0000-\u001f\u007f]/.test(c.name + c.version) && customIcons.includes(c.icon) &&
    Object.keys(c).every(key => ["name", "version", "icon"].includes(key));
}

export function customOf(meta: Record<string, unknown> | undefined, id: string) {
  if (!customId(id)) return;
  const profiles = meta?.softwareSettings as Record<string, { custom?: unknown }> | undefined;
  const value = profiles?.[id]?.custom;
  return validCustom(value) ? value : undefined;
}

// Most preset IDs already match their display names after normalization.
const labels = new Map([
  ["proxmox-ve", "Proxmox VE"], ["adguard", "AdGuard Home"], ["cnpg", "CloudNativePG"],
  ["claude-rc", "Claude runtime"], ["argocd", "Argo CD"], ["homeassistant", "Home Assistant"],
  ["llamacpp", "llama.cpp"], ["openwebui", "Open WebUI"],
]);
export const nameKey = (name: string) => name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
export function softwareLabel(meta: Record<string, unknown>, id: string) {
  return customOf(meta, id)?.name ?? labels.get(id) ?? id;
}
