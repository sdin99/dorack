import assert from "node:assert/strict";
import { TlsHistory, warningDays } from "../api/dist/lib/summary-tls-notice.js";

const day = 86_400_000, until = 200 * day;
const chain = { from: until - 90 * day, until, digest: "local-only" };
for (const [d, prior] of [[30, undefined], [7, 30], [1, 7]]) {
  const at = until - d * day;
  assert.equal(warningDays(chain, at - 1), prior);
  assert.equal(warningDays(chain, at), d);
  assert.equal(warningDays(chain, at + 1), d);
}
assert.equal(warningDays(chain, until), undefined);
assert.equal(warningDays({ ...chain, from: until - day }, until - 60_000), undefined);
assert.equal(warningDays({ ...chain, from: until - 7 * day }, until - 2 * day), undefined);

const history = new TlsHistory();
const host = "summary.example.com";
const start = until - 6 * day;
const snapshot = now => history.details(host, chain, undefined, now);
assert.equal(history.update(chain, undefined, start, true).kind, "expiring");
assert.equal(snapshot(start + 1).notice.at, start);
assert.equal(snapshot(start + 1).checkedAt, start);
assert.equal(history.update(chain, "files", start + 2, true).kind, "replacement");
assert.equal(history.update(chain, "files", start + 3, true).at, start + 2);
assert.equal(snapshot(start + 4).notice.kind, "expiring");
assert.equal(snapshot(until - 1).notice.remaining, 1);
assert.equal(snapshot(until - 1).notice.at, until - 1); // observed a new warning window
assert.equal(snapshot(until).notice.kind, "expired");
const expired = history.details(host, undefined, "expired", until + 1);
assert.equal(expired.expiresAt, null);
assert.equal(expired.lastExpiredAt, until);
assert.equal(expired.checkedAt, start + 3);
assert.ok(!JSON.stringify(expired).includes(chain.digest));

const next = { ...chain, digest: "renewed", from: until, until: until + 90 * day };
const recovered = history.update(next, undefined, until + 2, true);
assert.equal(recovered.kind, "recovered");
assert.deepEqual(history.update(next, undefined, until + day + 1, true), recovered);
assert.equal(history.update(next, undefined, until + day + 2), null);
const other = new TlsHistory();
assert.equal(other.update(next, undefined, until + 2), null);
assert.equal(other.update(undefined, "early", until + 3).kind, "early");
assert.equal(other.update(undefined, "bind", until + 4).kind, "blocked");
assert.equal(new TlsHistory().update(chain, undefined, chain.from - 1).kind, "early");
assert.equal(new TlsHistory().update(chain, undefined, chain.from), null);
assert.equal(new TlsHistory().update(chain, undefined, until + 1).kind, "expired");
assert.equal(new TlsHistory().details(host, undefined, "expired", start).lastExpiredAt, null);
console.log("ok: expiry thresholds, short lifetimes, deduplication, recovery retention and instance isolation");
