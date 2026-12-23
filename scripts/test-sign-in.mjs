// Pure rules only: run after the api build. Signing in itself is covered by
// e2e/tests/43-two-factor.spec.ts.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

process.env.POSTGRES_USERNAME ??= "test";
process.env.POSTGRES_PASSWORD ??= "test";
process.env.DORACK_AUTH_SECRET = "test-secret";
process.env.DORACK_GIT_TOKEN_KEY ??= Buffer.alloc(32).toString("base64");
const { clientAddress, proxyList, visitor } = await import("../api/dist/lib/client-address.js");
const { base32, clockGap, matchStep, newRecoveryCodes, recoveryHash, stepAt, totp } = await import("../api/dist/lib/totp.js");
const { seal, unseal } = await import("../api/dist/lib/seal.js");

// ── who is asking ──
const proxies = proxyList("192.0.2.10, 198.51.100.0/24,2001:db8:1::/48");
assert.equal(proxyList(undefined), null);
assert.equal(proxyList(" , "), null);
for (const wrong of ["proxy.example.com", "192.0.2.0/33", "192.0.2.0/0", "192.0.2.0/", "192.0.2.0/8/8", "::/0", "*"]) {
  assert.throws(() => proxyList(wrong), /DORACK_TRUSTED_PROXIES/, wrong);
}
// Nobody is believed without the setting, whatever the header says.
assert.equal(clientAddress("203.0.113.7", "192.0.2.99", null), "203.0.113.7");
assert.equal(clientAddress("203.0.113.7", "192.0.2.99", proxies), "203.0.113.7");
// A listed proxy is believed, but only about the address it added itself.
assert.equal(clientAddress("192.0.2.10", "203.0.113.7", proxies), "203.0.113.7");
assert.equal(clientAddress("::ffff:192.0.2.10", "192.0.2.99, 203.0.113.7", proxies), "203.0.113.7");
assert.equal(clientAddress("192.0.2.10", "192.0.2.99, 203.0.113.7, 198.51.100.4", proxies), "203.0.113.7");
assert.equal(clientAddress("2001:db8:1::5", "2001:db8:9::1", proxies), "2001:db8:9::1");
// Nothing readable leaves the proxy itself, never something the client chose.
assert.equal(clientAddress("192.0.2.10", undefined, proxies), "192.0.2.10");
assert.equal(clientAddress("192.0.2.10", "203.0.113.7, unknown", proxies), "192.0.2.10");
assert.equal(clientAddress(undefined, "203.0.113.7", proxies), "unknown");
// One household or server holds a whole IPv6 /64.
assert.equal(visitor("203.0.113.7"), "203.0.113.7");
assert.equal(visitor("2001:db8:0:7::1"), visitor("2001:DB8:0:7:ffff:1:2:3"));
assert.notEqual(visitor("2001:db8:0:7::1"), visitor("2001:db8:0:8::1"));
assert.equal(visitor("::1"), "0:0:0:0::/64");
assert.equal(visitor("fe80::1%eth0"), "fe80:0:0:0::/64");

// ── codes: the SHA-1 vectors of RFC 6238, last six digits ──
const rfc = Buffer.from("12345678901234567890");
for (const [seconds, code] of [[59, "287082"], [1111111109, "081804"], [1111111111, "050471"],
  [1234567890, "005924"], [2000000000, "279037"], [20000000000, "353130"]]) {
  assert.equal(totp(rfc, stepAt(seconds * 1000)), code);
}
assert.equal(base32(rfc), "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
assert.equal(base32(Buffer.from("foob")), "MZXW6YQ");
const now = 1000;
for (const away of [-1, 0, 1]) assert.equal(matchStep(rfc, totp(rfc, now + away), now), now + away);
for (const away of [-2, 2, 40]) assert.equal(matchStep(rfc, totp(rfc, now + away), now), null);
assert.equal(matchStep(rfc, totp(rfc, now).replace(/.{3}/, "$& "), now), now);
for (const wrong of [undefined, null, 287082, "", "12345", "1234567", "12345a", ["1"]]) assert.equal(matchStep(rfc, wrong, now), null);
assert.equal(clockGap(rfc, totp(rfc, now + 10), now), 5);
assert.equal(clockGap(rfc, totp(rfc, now - 2), now), 1);
assert.equal(clockGap(rfc, totp(rfc, now + 500), now), null);

// ── recovery codes ──
const codes = newRecoveryCodes();
assert.equal(new Set(codes).size, 8);
for (const code of codes) assert.match(code, /^[0-9a-hjkmnp-tv-z]{4}(-[0-9a-hjkmnp-tv-z]{4}){3}$/);
const hash = recoveryHash("0123-4567-89ab-cdef");
assert.equal(hash, createHash("sha256").update("dorack-recovery:0123456789abcdef").digest("hex"));
assert.equal(recoveryHash(" O123 4567 89AB CDEF "), hash);
assert.equal(recoveryHash("oL23456789abcdef"), hash);
for (const wrong of [undefined, null, 1, "", "0123-4567-89ab-cde", "0123-4567-89ab-cdef-0", "x".repeat(65), {}]) {
  assert.equal(recoveryHash(wrong), null);
}

// ── sealed text ──
const sealed = seal("key:a", "비밀");
assert.equal(unseal("key:a", sealed), "비밀");
assert.notEqual(seal("key:a", "비밀"), sealed);
assert.equal(unseal("key:b", sealed), null);
const raw = Buffer.from(sealed, "base64url");
for (const at of [0, 12, raw.length - 1]) {
  const changed = Buffer.from(raw);
  changed[at] ^= 1;
  assert.equal(unseal("key:a", changed.toString("base64url")), null);
}
for (const wrong of [undefined, null, "", "abc", 5, "x".repeat(5000)]) assert.equal(unseal("key:a", wrong), null);
console.log("sign-in rules: ok");
