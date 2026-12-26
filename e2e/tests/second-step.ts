import { createHmac } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
import { ADMIN_PASS, ADMIN_USER } from "./fixtures.js";

// What an authenticator app shows, thirty seconds at a time.
export const now = () => Math.floor(Date.now() / 30_000);
export function codeAt(step: number, key: string) {
  const bits = [...key].map(c => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("");
  const bytes = Buffer.from(bits.match(/.{8}/g)!.map(byte => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", bytes).update(counter).digest();
  return String((mac.readUInt32BE(mac[19] & 15) & 0x7fffffff) % 1e6).padStart(6, "0");
}
export const post = (api: APIRequestContext, action: string, data: object) => api.post("/api/auth/two-factor/" + action, { data });
export const signIn = (api: APIRequestContext, second: object = {}) =>
  api.post("/api/auth/login", { data: { username: ADMIN_USER, password: ADMIN_PASS, ...second } });
