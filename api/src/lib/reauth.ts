// Ask for the password again before a signed-in user changes how sign-in works.
import { findUser, passwordOf } from "./accounts.js";
import { verifyPassword } from "./password.js";
import { rateLimit, rateLimitReset } from "./ratelimit.js";

export async function reauth(userId: string, password: unknown): Promise<"ok" | "wrong" | "limited"> {
  const key = "reauth:" + userId;
  if (!rateLimit(key, { windowMs: 15 * 60_000, max: 10 })) return "limited";
  const user = await findUser(userId), hash = user && passwordOf(user);
  if (!hash || typeof password !== "string" || password.length > 1024 || !verifyPassword(password, hash)) return "wrong";
  rateLimitReset(key);
  return "ok";
}
