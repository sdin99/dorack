import type { CurrentState } from "./api";
import type { TlsDetails, TlsNotice } from "../../../../api/src/lib/summary-tls-notice";

export type { TlsDetails };
export type BellNotice = TlsNotice & { paused: boolean };
export const tlsNoticeKey = ["summary-tls-notice"] as const;
export const fetchTlsNotice = () => request<BellNotice | null>("/tls-notice");

export type Summary = Record<CurrentState, number>;
export type Preview = { previewId: string; summary: Summary; overlap: boolean };
export type SummaryKey = {
  id: string; name: string; nodeUids: string[]; issuedAt: string; expiresAt: string;
  revokedAt: string | null; suspendedAt: string | null; lastUsedAt: string | null;
  externalAllowedAt: string | null;
  /** Whose it is. Only they can allow it, but every administrator can revoke it. */
  mine: boolean; maker: string | null;
};
export type AccessReview = {
  row: SummaryKey; summary: Summary; overlap: boolean; limit: number; until: number; proof: string;
};
export type ActivityFilter = "all" | "allowed" | "denied" | "management";
export type Activity = { items: { at: number; reason: string; count: number }[]; before: number | null };

async function send(path = "", method = "GET", body?: unknown) {
  const response = await fetch("/api/summary-keys" + path, {
    method, cache: "no-store", credentials: "same-origin", redirect: "error",
    headers: { "X-Dorack-UI": "summary-keys", "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) throw new Error(response.status === 409 ? "changed" : "failed");
  return response;
}

async function request<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const response = await send(path, method, body);
  return response.json();
}

const transportErrors = ["config", "files", "certificate", "validity", "bind"] as const;
export type TransportError = typeof transportErrors[number];
export async function listSummaryKeys() {
  const response = await send();
  const rows: SummaryKey[] = await response.json();
  const flag = response.headers.get("X-Dorack-Summary-Enabled");
  const paused = response.headers.get("X-Dorack-Summary-Paused");
  if (![flag, paused].every(v => v === "true" || v === "false")) throw new Error("failed");
  const error = response.headers.get("X-Dorack-Summary-Error");
  const transportError = transportErrors.find(value => value === error);
  if (error !== null && (!transportError || flag === "true")) throw new Error("failed");
  const tls = response.headers.get("X-Dorack-Summary-TLS");
  const replacementError = transportErrors.find(value => value === tls);
  if (tls !== null && tls !== "available" && (!replacementError || flag !== "true")) throw new Error("failed");
  const details: TlsDetails | null = JSON.parse(response.headers.get("X-Dorack-TLS-Details") ?? "null");
  if (details && (!tls || !details.host || !Number.isFinite(details.checkedAt))) throw new Error("failed");
  return { rows, configured: flag === "true", paused: paused === "true", transportError,
    canRecheck: tls !== null, replacementError, details };
}
export const recheckTls = () => request<{ checked: true }>("/tls-recheck", "POST", {});
export type ResumeReview = {
  rows: { id: string; name: string; expiresAt: string; count: number }[];
  proof: string; until: number;
};
export const pauseSummary = () => request<{ paused: true }>("/pause", "POST", { confirm: true });
export const reviewResume = () => request<ResumeReview>("/resume-preview", "POST", {});
export const resumeSummary = ({ proof, until }: ResumeReview) =>
  request<{ paused: false }>("/resume", "POST", { proof, until, confirm: true });
export const previewAccess = (id: string) => request<AccessReview>("/" + id + "/access-preview", "POST", {});
export const allowAccess = ({ row, until, proof }: AccessReview) =>
  request<SummaryKey>("/" + row.id + "/allow", "POST", { until, proof, confirm: true });
export const keyActivity = (id: string, filter: ActivityFilter, before?: number) =>
  request<Activity>("/" + id + "/activity?filter=" + filter + (before ? "&before=" + before : ""));
export const previewKey = (name: string, nodeUids: string[], expiresAt: string) =>
  request<Preview>("/preview", "POST", { name, nodeUids, expiresAt });
export const issueKey = (previewId: string) =>
  request<SummaryKey & { key: string }>("/issue", "POST", { previewId, confirm: true });
export const revokeKey = (id: string) => request<SummaryKey>("/" + id, "DELETE");
export const previewIssued = (id: string) => request<Summary>("/" + id + "/preview");
