// Ask for the password again before a signed-in user changes how sign-in works.
import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { users } from "../db/schema.js";
import { verifyPassword } from "./password.js";
import { rateLimit, rateLimitReset } from "./ratelimit.js";

export async function reauth(userId: string, password: unknown): Promise<"ok" | "wrong" | "limited"> {
  const key = "reauth:" + userId;
  if (!rateLimit(key, { windowMs: 15 * 60_000, max: 10 })) return "limited";
  const [row] = await db.select({ hash: users.passwordHash }).from(users).where(eq(users.id, userId));
  if (!row || typeof password !== "string" || password.length > 1024 || !verifyPassword(password, row.hash)) return "wrong";
  rateLimitReset(key);
  return "ok";
}
