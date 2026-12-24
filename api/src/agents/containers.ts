// What a host's container list says about a program and its version. Pure, and
// careful: a wrong version is worse than none.

// none: no Docker there, off: not turned on, down: Docker does not answer,
// stopped: the program that asks it is not running.
export const DOCKER_STATES = ["none", "off", "on", "down", "stopped"] as const;
export interface DockerFacts {
  state: typeof DOCKER_STATES[number];
  engine?: string;
  total?: number; // more than are listed on a host with very many
  containers?: Container[];
}

export interface Container {
  name: string;
  project?: string;
  image?: string;
  label?: string;
  state: string;
  health?: string;
  exitCode?: number;
}

// Images whose tag or label carries the version of the program itself. The
// same name elsewhere can be somebody's own build with its own numbers.
const programs: Record<string, string[]> = {
  adguard: ["adguard/adguardhome"],
  grafana: ["grafana/grafana", "grafana/grafana-oss", "grafana/grafana-enterprise"],
  homeassistant: ["homeassistant/home-assistant", "home-assistant/home-assistant", "linuxserver/homeassistant"],
  jellyfin: ["jellyfin/jellyfin", "linuxserver/jellyfin"],
  langfuse: ["langfuse/langfuse"],
  litellm: ["berriai/litellm", "berriai/litellm-database"],
  llamacpp: ["ggml-org/llama.cpp"],
  magnitude: ["magnitudedev/magnitude"],
  n8n: ["n8nio/n8n", "docker.n8n.io/n8nio/n8n"],
  nextcloud: ["nextcloud", "linuxserver/nextcloud"],
  nginx: ["nginx", "nginxinc/nginx-unprivileged", "linuxserver/nginx"],
  ollama: ["ollama/ollama"],
  openwebui: ["open-webui/open-webui"],
  postgresql: ["postgres"],
  prometheus: ["prom/prometheus", "prometheus/prometheus"],
  qdrant: ["qdrant/qdrant"],
  redis: ["redis"],
  strata: ["niko1221/strata"],
  traefik: ["traefik"],
  vllm: ["vllm/vllm-openai"],
};
const byImage = new Map(Object.entries(programs).flatMap(([id, images]) => images.map(image => [image, id] as const)));
const REGISTRY = /^(?:(?:docker|index\.docker|registry-1\.docker|ghcr|quay|lscr)\.io\/)?(?:library\/)?/;

function split(image: string) {
  const at = image.lastIndexOf(":");
  return at > image.lastIndexOf("/") ? [image.slice(0, at), image.slice(at + 1)] : [image, ""];
}

export function programOf(image: string | undefined) {
  return image ? byImage.get(split(image)[0].replace(REGISTRY, "")) : undefined;
}

// The tag names the version, unless it only names a line of them, such as 1.27
// for 1.27.3. Then, and for tags such as latest, the image's label knows more.
export function versionOf(image: string | undefined, label: string | undefined) {
  const tag = split(image ?? "")[1].match(/^(?:main-v|v)?(\d{1,4}(?:\.\d+)*)(?=$|[-_+])/)?.[1];
  const claimed = label?.match(/^v?(\d+(?:\.\d+)+)/)?.[1];
  if (tag && claimed !== tag && !claimed?.startsWith(tag + ".")) return tag;
  return claimed;
}

export type ContainerView = ReturnType<typeof containerFacts>;
export const containerFacts = (c: Container) => ({
  name: c.name, project: c.project, image: c.image, state: c.state, health: c.health, exitCode: c.exitCode,
  program: programOf(c.image), version: versionOf(c.image, c.label),
});

// One version per program, or none where the host runs several.
export function versionsOf(packages: Record<string, string> | undefined, docker: DockerFacts | undefined) {
  const found = new Map<string, Set<string>>();
  const add = (id: string, version: string) => found.set(id, (found.get(id) ?? new Set()).add(version));
  for (const [id, version] of Object.entries(packages ?? {})) if (id !== "docker" || !docker?.engine) add(id, version);
  if (docker?.engine) add("docker", docker.engine);
  for (const { program, version } of (docker?.containers ?? []).map(containerFacts)) {
    // One whose version is unknown may well be another one.
    if (program) add(program, version ?? "");
  }
  return Object.fromEntries([...found].flatMap(([id, [version, ...others]]) => version && !others.length ? [[id, version]] : []));
}
