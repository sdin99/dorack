// Six-digit codes from an authenticator app (RFC 6238: SHA-1, 30 seconds),
// and the recovery codes that stand in for a lost phone. Pure rules, no storage.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const STEP_MS = 30_000;
export const stepAt = (now = Date.now()) => Math.floor(now / STEP_MS);

export function totp(secret: Buffer, step: number) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", secret).update(counter).digest();
  const at = mac[mac.length - 1] & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** The step a code belongs to, or null. Looks one step back and ahead by default. */
export function matchStep(secret: Buffer, code: unknown, now = stepAt(), reach = 1): number | null {
  const digits = typeof code === "string" ? code.replace(/\s/g, "") : "";
  if (!/^\d{6}$/.test(digits)) return null;
  const given = Buffer.from(digits);
  for (let away = 0; away <= reach; away++) {
    for (const step of away ? [now - away, now + away] : [now]) {
      if (step >= 0 && timingSafeEqual(Buffer.from(totp(secret, step)), given)) return step;
    }
  }
  return null;
}

/** Minutes between the two clocks when only the clock is wrong, up to an hour. */
export function clockGap(secret: Buffer, code: unknown, now = stepAt()): number | null {
  const step = matchStep(secret, code, now, 120);
  return step === null ? null : Math.max(1, Math.round(Math.abs(step - now) * STEP_MS / 60_000));
}

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function base32(bytes: Buffer) {
  let bits = 0, held = 0, text = "";
  for (const byte of bytes) {
    held = (held << 8 | byte) & 0xffff;
    bits += 8;
    while (bits >= 5) { bits -= 5; text += BASE32[held >> bits & 31]; }
  }
  return bits ? text + BASE32[held << 5 - bits & 31] : text;
}

// 80 random bits each. No i, l, o or u, so a handwritten code reads back.
const LETTERS = "0123456789abcdefghjkmnpqrstvwxyz";
export const RECOVERY_CODES = 8;
export function newRecoveryCodes() {
  return Array.from({ length: RECOVERY_CODES }, () =>
    [...randomBytes(16)].map(byte => LETTERS[byte & 31]).join("").replace(/.{4}(?=.)/g, "$&-"));
}

/** What is stored. Null when the text cannot be a recovery code. */
export function recoveryHash(code: unknown) {
  if (typeof code !== "string" || code.length > 64) return null;
  const plain = code.toLowerCase().replace(/[^0-9a-z]/g, "").replace(/o/g, "0").replace(/[il]/g, "1");
  return plain.length === 16 ? createHash("sha256").update("dorack-recovery:" + plain).digest("hex") : null;
}
