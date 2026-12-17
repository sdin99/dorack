import type { CurrentState } from "./api";

export type Summary = Record<CurrentState, number>;
export type Preview = { previewId: string; summary: Summary; overlap: boolean };
export type SummaryKey = {
  id: string; name: string; nodeUids: string[]; issuedAt: string; expiresAt: string;
  revokedAt: string | null; suspendedAt: string | null; lastUsedAt: string | null;
};

async function request<T>(path = "", method = "GET", body?: unknown): Promise<T> {
  const response = await fetch("/api/summary-keys" + path, {
    method, cache: "no-store", credentials: "same-origin", redirect: "error",
    headers: { "X-Dorack-UI": "summary-keys", "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) throw new Error(response.status === 409 ? "changed" : "failed");
  return response.json();
}

export const listSummaryKeys = () => request<SummaryKey[]>();
export const previewKey = (name: string, nodeUids: string[], expiresAt: string) =>
  request<Preview>("/preview", "POST", { name, nodeUids, expiresAt });
export const issueKey = (previewId: string) =>
  request<SummaryKey & { key: string }>("/issue", "POST", { previewId, confirm: true });
export const revokeKey = (id: string) => request<SummaryKey>("/" + id, "DELETE");
export const previewIssued = (id: string) => request<Summary>("/" + id + "/preview");
