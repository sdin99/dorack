// AES-256-GCM with a key derived from DORACK_AUTH_SECRET. The context is part
// of the seal, so text sealed for one user or purpose does not open for another.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { env } from "./env.js";

const key = Buffer.from(hkdfSync("sha256", env.AUTH_SECRET, "", "dorack two-factor v1", 32));

export function seal(context: string, text: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv).setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

/** Null when it was changed, belongs to another context, or the secret is new. */
export function unseal(context: string, sealed: unknown) {
  if (typeof sealed !== "string" || sealed.length > 4096) return null;
  const raw = Buffer.from(sealed, "base64url");
  if (raw.length < 28) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12), { authTagLength: 16 })
      .setAAD(Buffer.from(context)).setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
  } catch { return null; }
}
