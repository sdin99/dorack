// Checks a program through its own API and reads what it says about itself.
// Which paths, and why only those, is in lib/program-apis.ts.

import { programApis, programUrl, versionKey, type LoadedModel } from "../../lib/program-apis.js";
import type { ProbeAdapter } from "../types.js";
import { errMsg } from "./http.js";

const MAX_BYTES = 256 * 1024;
const MAX_MODELS = 20;

export const programAdapters: ProbeAdapter[] = Object.entries(programApis).map(([type, api]) => ({
  type,
  async probe(config, ctx) {
    const base = programUrl(config.url);
    if (!base) return { status: "unknown", message: "program check needs an address" };
    const start = performance.now();
    let up: Answer;
    try {
      up = await ask(base + api.up, ctx.signal);
    } catch (e) {
      return { status: "err", latencyMs: since(start),
        message: ctx.signal.aborted ? `timeout after ${ctx.timeoutMs}ms` : errMsg(e) };
    }
    const latencyMs = since(start);
    if (!up.ok) return { status: "err", latencyMs, message: `HTTP ${up.status}` };

    // The rest only adds to the answer. A program that wants a key for it, or
    // is too slow with it, still works.
    const more = (path: string | undefined) => !path ? undefined : path === api.up ? up
      : ask(base + path, ctx.signal).catch(() => undefined);
    const [about, memory] = await Promise.all([more(api.version?.path), more(api.models)]);
    const version = api.version && about?.ok ? versionIn(about.body, api.version.key) : undefined;
    const models = memory?.ok ? modelsIn(memory.body) : undefined;
    // Something else can answer 200 there, such as a web page for every path.
    const noModels = !!memory && !models && (memory.ok || memory.status === 404);
    if (noModels || (api.version?.path === api.up && !version)) return { status: "err", latencyMs, message: "another program answers" };
    return {
      status: "ok", latencyMs, message: version ? `version ${version}` : `HTTP ${up.status}`,
      observed: { ...(version && { [versionKey(type)]: version }), ...(models && { loadedModels: models }) },
    };
  },
}));

const since = (start: number) => Math.round(performance.now() - start);

type Answer = { ok: boolean; status: number; body: unknown };

async function ask(url: string, signal: AbortSignal): Promise<Answer> {
  const res = await fetch(url, { signal, redirect: "manual", headers: { Accept: "application/json" } });
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += chunk.length;
    if (size > MAX_BYTES) break; // also ends the transfer
    chunks.push(chunk);
  }
  let body: unknown;
  try { body = size > MAX_BYTES ? undefined : JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { /* not JSON */ }
  return { ok: res.ok, status: res.status, body };
}

const bag = (value: unknown) => (value && typeof value === "object" ? value : {}) as Record<string, unknown>;

function versionIn(body: unknown, key: string): string | undefined {
  const value = key.split(".").reduce<unknown>((at, part) => bag(at)[part], body);
  // Also a build such as llama.cpp's b6987-1a2b3c4.
  return typeof value === "string" ? value.match(/^v?([a-z]?\d[\w.+-]{0,63})$/)?.[1] : undefined;
}

function modelsIn(body: unknown): LoadedModel[] | undefined {
  const { models } = bag(body);
  if (!Array.isArray(models)) return;
  return models.slice(0, MAX_MODELS).flatMap(model => {
    const { name, size, size_vram: onGpu } = bag(model);
    if (typeof name !== "string" || !name || name.length > 200) return [];
    const bytes = typeof size === "number" && size > 0 ? size : 0;
    const gpu = bytes && typeof onGpu === "number" && onGpu > 0 ? Math.min(100, Math.round(onGpu / bytes * 100)) : 0;
    return [{ name, size: bytes, gpu }];
  });
}
