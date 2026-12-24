// Request-body validation for the write endpoints.
//
// Why by hand rather than zod: the surface is two resources, and the thing
// that actually matters here is the error text. A script is the caller now,
// and a script cannot tell "my request was wrong" from "the server broke"
// unless the first is a 400 that names the field. Previously every route did
// `db.insert(...).values(body)` with the parsed JSON, so a bad request became
// a Postgres error surfaced as a 500 — and a client with retry logic will
// send that same bad request again, forever.
//
// If this grows much past node/edge, or once api and web share schemas,
// swap it for a schema library. It is deliberately small, not principled.

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

import { agentProbeError, containerProbeError, isAgentProbe, isContainerProbe } from "../agents/policy.js";
import { validMultiplier } from "../health/current.js";
import { NODE_TYPES } from "./node-types.js";
import { customId } from "./custom-software.js";
import { mcpUrl } from "./mcp-servers.js";
import { programApi, programUrl } from "./program-apis.js";
import { serviceSoftwareError } from "./service-software.js";

const NODE_ID = /^[a-z0-9][a-z0-9/_-]{0,127}$/;
const STATUSES = ["ok", "warn", "err", "unknown"] as const;

function str(v: unknown, field: string, max: number, { required = true } = {}): string | undefined {
  if (v === undefined || v === null) {
    if (required) throw new ValidationError(`${field} is required`);
    return undefined;
  }
  if (typeof v !== "string") throw new ValidationError(`${field} must be a string`);
  const t = v.trim();
  if (required && !t) throw new ValidationError(`${field} must not be empty`);
  if (t.length > max) throw new ValidationError(`${field} must be ${max} characters or fewer`);
  return t;
}

function plainObject(v: unknown, field: string): Record<string, unknown> | undefined {
  if (v === undefined) return undefined;
  if (v === null || typeof v !== "object" || Array.isArray(v)) {
    throw new ValidationError(
      field === "body" ? "body must be a JSON object" : `${field} must be an object`,
    );
  }
  return v as Record<string, unknown>;
}

function stringArray(v: unknown, field: string): string[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v)) throw new ValidationError(`${field} must be an array of strings`);
  for (const item of v) {
    if (typeof item !== "string") throw new ValidationError(`${field} must contain only strings`);
  }
  return v as string[];
}

function position(v: unknown): { x: number; y: number } | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== "object" || Array.isArray(v)) {
    throw new ValidationError("position must be {x, y} or null");
  }
  const { x, y } = v as Record<string, unknown>;
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new ValidationError("position.x and position.y must be finite numbers");
  }
  return { x: x as number, y: y as number };
}

export interface NodeInput {
  id?: string;
  type?: string;
  parentId?: string | null;
  name?: string;
  status?: (typeof STATUSES)[number];
  meta?: Record<string, unknown>;
  tags?: string[];
  position?: { x: number; y: number } | null;
}

// Only a public endpoint and scheduling options belong in inventory.
const policyKeys = ["intervalMs", "failureThreshold", "timeoutMs", "freshnessMultiplier"];
const badPolicy = (probe: Record<string, unknown>) =>
  policyKeys.some(k => k in probe && (!Number.isSafeInteger(probe[k]) || Number(probe[k]) < 1));

function checkProbePolicy(value: unknown, key?: string) {
  const probe = value as Record<string, unknown> | undefined;
  if (probe?.freshnessMultiplier !== undefined && !validMultiplier(probe.freshnessMultiplier)) {
    throw new ValidationError("freshnessMultiplier must be an integer from 2 to 10");
  }
  if (probe?.transport === "agent") {
    const error = key || !isAgentProbe(probe) ? "only a node's own system check can use an agent" : agentProbeError(probe);
    if (error) throw new ValidationError(error);
  }
  if (probe?.transport === "container") {
    const error = key || !isContainerProbe(probe) ? "only a node's own check can follow a container" : containerProbeError(probe);
    if (error) throw new ValidationError(error);
  }
  if (probe && programApi(probe.type) && (key !== probe.type || !programUrl(probe.url) || badPolicy(probe) ||
    Object.keys(probe).some(k => !["type", "url", ...policyKeys].includes(k)))) {
    throw new ValidationError(`Invalid ${probe.type} check. It takes only that program's own address, without a login.`);
  }
  // The check of a registered MCP server, or a node's own.
  if (probe?.type === "mcp" && ((key && !customId(key)) || !mcpUrl(probe.url) || badPolicy(probe) ||
    Object.keys(probe).some(k => !["type", "url", ...policyKeys].includes(k)))) {
    throw new ValidationError("Invalid mcp check. It takes only the server's own address, without a login.");
  }
  if (probe?.type !== "postgresql") return;
  const allowed = ["type", "host", "port", "database", ...policyKeys];
  if (key !== "postgresql" || Object.keys(probe).some(k => !allowed.includes(k)) ||
    typeof probe.host !== "string" || !probe.host || /[@/,\s]/.test(probe.host) ||
    typeof probe.database !== "string" || !probe.database || probe.database.includes("://") ||
    typeof probe.port !== "number" || !Number.isInteger(probe.port) || probe.port < 1 || probe.port > 65535 ||
    badPolicy(probe)) {
    throw new ValidationError("Invalid PostgreSQL endpoint. Configure credentials on the server only.");
  }
}

// In a partial PATCH only the supplied fields need validation.
export function validateNode(body: unknown, { partial = false } = {}): NodeInput {
  const b = plainObject(body, "body");
  if (!b) throw new ValidationError("body must be a JSON object");

  const out: NodeInput = {};
  if ("uid" in b) throw new ValidationError("uid is read-only");
  if ("editVersion" in b) throw new ValidationError("editVersion is read-only");
  if ("archivedAt" in b) throw new ValidationError("archivedAt is read-only");

  if (!partial || b.id !== undefined) {
    const id = str(b.id, "id", 128);
    // Same shape as everywhere else an id is accepted: it ends up in URLs
    // and in `[[node:...]]` references, so it cannot carry spaces or case.
    if (id && !NODE_ID.test(id)) {
      throw new ValidationError(
        "id must be lowercase letters, digits, '-', '_' or '/', starting with a letter or digit",
      );
    }
    out.id = id;
  }
  if (!partial || b.type !== undefined) {
    const type = str(b.type, "type", 64);
    // Checked like status, not like a free-text label. An unrecognised type
    // does not fail anywhere: the icon falls back and the detail panel comes
    // up empty, so the node looks fine until somebody reads it. Naming the
    // vocabulary in the error is the point — the caller that got this wrong
    // was a script, and a script cannot go and look.
    if (type && !NODE_TYPES.includes(type)) {
      throw new ValidationError(`type must be one of: ${NODE_TYPES.join(", ")}`);
    }
    out.type = type;
  }
  if (!partial || b.name !== undefined) out.name = str(b.name, "name", 256);

  if (b.parentId !== undefined) {
    out.parentId = b.parentId === null ? null : (str(b.parentId, "parentId", 128) as string);
  }
  if (b.status !== undefined) {
    if (!STATUSES.includes(b.status as never)) {
      throw new ValidationError(`status must be one of: ${STATUSES.join(", ")}`);
    }
    out.status = b.status as NodeInput["status"];
  }
  if (b.meta !== undefined) out.meta = plainObject(b.meta, "meta");
  checkProbePolicy(out.meta?.probe);
  for (const [id, probe] of Object.entries(out.meta?.softwareProbes ?? {})) checkProbePolicy(probe, id);
  for (const [id, profile] of Object.entries(out.meta?.softwareSettings ?? {})) {
    const links = stringArray((profile as { edgeIds?: unknown } | null)?.edgeIds, "edgeIds");
    if (links?.some(link => !isEdgeId(link))) {
      throw new ValidationError("edgeIds must contain canonical edge UUIDs");
    }
    checkProbePolicy((profile as { endpoint?: unknown } | null)?.endpoint, id);
    const modes = (profile as { fieldModes?: unknown } | null)?.fieldModes;
    if (modes !== undefined) {
      const values = plainObject(modes, "fieldModes");
      if (Object.values(values ?? {}).some(mode => typeof mode !== "string" || !["auto", "manual", "unset"].includes(mode))) {
        throw new ValidationError("Each fieldModes entry must be auto, manual or unset");
      }
    }
  }
  if (b.tags !== undefined) out.tags = stringArray(b.tags, "tags");
  if (b.position !== undefined) out.position = position(b.position);

  if (partial && Object.keys(out).length === 0) {
    throw new ValidationError("no known fields to update");
  }
  // Both the append-with-ordering and the single-node route create nodes.
  // PATCH needs the locked existing row and is checked after the merge.
  if (!partial && out.type) {
    const issue = serviceSoftwareError(out.type, out.meta ?? {});
    if (issue) throw new ValidationError(issue);
  }
  return out;
}

export function isEdgeId(id: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id);
}

export interface EdgeInput {
  sourceId?: string;
  targetId?: string;
  type?: string;
  meta?: Record<string, unknown>;
}

export function validateEdge(body: unknown, { partial = false } = {}): EdgeInput {
  const b = plainObject(body, "body");
  if (!b) throw new ValidationError("body must be a JSON object");

  const out: EdgeInput = {};
  if (!partial || b.sourceId !== undefined) out.sourceId = str(b.sourceId, "sourceId", 128);
  if (!partial || b.targetId !== undefined) out.targetId = str(b.targetId, "targetId", 128);
  if (b.type !== undefined) out.type = str(b.type, "type", 64);
  if (b.meta !== undefined) out.meta = plainObject(b.meta, "meta");

  if (out.sourceId && out.targetId && out.sourceId === out.targetId) {
    throw new ValidationError("sourceId and targetId must differ");
  }
  if (partial && Object.keys(out).length === 0) {
    throw new ValidationError("no known fields to update");
  }
  return out;
}
