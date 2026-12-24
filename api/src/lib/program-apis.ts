// Programs that say over HTTP, without a key, whether they work. A check of
// this kind has the id of its program as its type, as with postgresql. Shared
// by the adapter, the validator and the web editors.
//
// ‼ Only paths that run no model. LiteLLM's /health asks every model it is
// set up with, which can cost money, and vLLM's /health_generate makes the
// model write something.
export interface ProgramApi {
  port: number; // the usual one, to suggest an address
  up: string; // answers 2xx while the program works
  version?: { path: string; key: string }; // a key such as system.comfyui_version is nested
  models?: string; // lists what is in memory now, without loading anything
  local?: boolean; // takes connections from its own computer only, until told otherwise
}

export const programApis: Readonly<Record<string, ProgramApi>> = {
  ollama: { port: 11434, up: "/api/version", version: { path: "/api/version", key: "version" }, models: "/api/ps", local: true },
  magnitude: { port: 10100, up: "/health", version: { path: "/health", key: "version" }, local: true },
  strata: { port: 8080, up: "/health", local: true },
  vllm: { port: 8000, up: "/health", version: { path: "/version", key: "version" } },
  llamacpp: { port: 9931, up: "/health", version: { path: "/props", key: "build_info" }, local: true },
  litellm: { port: 4000, up: "/health/liveliness" },
  openwebui: { port: 3000, up: "/health", version: { path: "/api/version", key: "version" } },
  comfyui: { port: 8188, up: "/system_stats", version: { path: "/system_stats", key: "system.comfyui_version" }, local: true },
  qdrant: { port: 6333, up: "/readyz", version: { path: "/", key: "version" } },
  langfuse: { port: 3000, up: "/api/public/health", version: { path: "/api/public/health", key: "version" } },
  n8n: { port: 5678, up: "/healthz" },
};

export function programApi(type: unknown): ProgramApi | undefined {
  return typeof type === "string" && Object.hasOwn(programApis, type) ? programApis[type] : undefined;
}

// The field its version is shown in, whether it is typed or read.
export const versionKey = (id: string) => id + "Version";

// An address and nothing else: a login or a key does not belong in it.
export function plainUrl(value: unknown): URL | undefined {
  if (typeof value !== "string") return;
  try {
    const url = new URL(value.trim());
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash) return url;
  } catch { /* not an address */ }
}

// The address the paths above are added to. A proxy may serve the program
// below a path of its own, so one is allowed.
export function programUrl(value: unknown): string | undefined {
  const url = plainUrl(value);
  return url && url.origin + url.pathname.replace(/\/+$/, "");
}

// What a check keeps about a model in memory: its size in bytes, and how much
// of it the GPU holds, in percent.
export interface LoadedModel { name: string; size: number; gpu: number }
