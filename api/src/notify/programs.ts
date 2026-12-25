// How the programs of the catalog are written. The web app has the same names
// beside everything else it knows about them (node-detail-schema.ts).

const names: Record<string, string> = {
  "proxmox-ve": "Proxmox VE", postgresql: "PostgreSQL", jellyfin: "Jellyfin", adguard: "AdGuard Home", traefik: "Traefik",
  nginx: "nginx", grafana: "Grafana", prometheus: "Prometheus", containerd: "containerd", kubelet: "kubelet",
  cnpg: "CloudNativePG", "claude-rc": "Claude runtime", argocd: "Argo CD", docker: "Docker", redis: "Redis",
  nextcloud: "Nextcloud", homeassistant: "Home Assistant", ollama: "Ollama", magnitude: "Magnitude", strata: "Strata",
  vllm: "vLLM", llamacpp: "llama.cpp", litellm: "LiteLLM", openwebui: "Open WebUI", comfyui: "ComfyUI",
  qdrant: "Qdrant", langfuse: "Langfuse", n8n: "n8n",
};
export const programName = (id: string) => names[id] ?? id;
