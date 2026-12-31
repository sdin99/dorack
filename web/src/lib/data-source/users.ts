// The people who may sign in, the links they choose a password with, where
// somebody is signed in, and what everybody did.
import { getJSON, sendJSON, type Role } from "./api";

export const ROLES: Role[] = ["admin", "editor", "viewer"];
export interface Person {
  id: string; username: string; role: Role; createdAt: string; suspendedAt: string | null; seenAt: string | null;
  /** They have chosen a password. */
  ready: boolean;
  linkUntil: string | null; twoFactor: boolean; devices: number;
  /** AI connections and API keys that stop when they are no administrator any more. */
  grants: number;
}
/** The token stands in for a password, so it is only in the answer that made it. */
export interface PasswordLink { token: string; expiresAt: string }

export const peopleKey = ["users"] as const;
export const fetchPeople = () => getJSON<{ me: string; users: Person[] }>("/api/users");
export const addPerson = (username: string, role: Role, password?: string) => sendJSON<PasswordLink>("POST", "/api/users", { username, role, password });
export const changePerson = (id: string, change: { role?: Role; suspended?: boolean }, password?: string) => sendJSON("PATCH", "/api/users/" + id, { ...change, password });
export const makeLink = (id: string, password?: string) => sendJSON<PasswordLink>("POST", `/api/users/${id}/link`, { password });
export const actOn = (id: string, action: "sign-out" | "two-factor-off" | "delete", password?: string) => sendJSON("POST", `/api/users/${id}/${action}`, { password });

export const GROUPS = ["account", "node", "book", "watch", "settings", "user"] as const;
export interface Did {
  position: number; at: string; userId: string; who: string; via: string | null; action: string; target: string | null;
  detail: { fields?: string[]; role?: Role; count?: number; text?: string } | null;
}
export const fetchActivity = (user: string, group: string, before: number) =>
  getJSON<{ rows: Did[]; more: boolean; people?: { id: string; name: string }[] }>("/api/users/activity?" + new URLSearchParams({
    ...(user && { user }), ...(group && { group }), ...(before && { before: String(before) }) }));

export interface Device { id: string; device: string | null; seenAt: string | null; createdAt: string; here: boolean }
export const fetchDevices = () => getJSON<Device[]>("/api/auth/sessions");
export const endDevice = (id: string) => sendJSON("DELETE", "/api/auth/sessions/" + id);

export const readInvite = (token: string) => sendJSON<{ username: string; first: boolean }>("POST", "/api/auth/invite", { token });
export const acceptInvite = (token: string, password: string) => sendJSON<{ signIn: boolean }>("POST", "/api/auth/invite/accept", { token, password });
