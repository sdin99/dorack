# Status summary proxy contract

**Test fixtures only. Do not deploy these configurations.** External reads
remain off by default. Prefer [direct HTTPS](../summary-access.md#direct-https)
when enabling restricted summaries. Verify certificates, the intended
audience and network isolation separately at the installation.

| HTTP/1.1 fixture | Passed | Reason to withhold a deployment example |
| --- | --- | --- |
| Traefik 3.8.2 | 6/7 | Original path changed before routing |
| Nginx 1.30.9 | 6/7 | Request and address markers in the upstream error log |
| Caddy 2.11.9 | 6/7 | Upstream address marker in the runtime error message |

These findings apply to the configurations tested here. Each failing
requirement keeps the command's exit code nonzero.

Run from the repository root with Node 22, Docker Compose with Linux
containers, and OpenSSL 3 or newer on PATH (or set `OPENSSL` to its executable).
The test was run with Docker Desktop. Use a local, disposable Docker context
with the three documentation subnets free. The proxy runs as UID 1000 and
needs read access to the temporary, bind-mounted test key.

```sh
node --test scripts/summary-proxy/proxy.test.mjs
node scripts/summary-proxy/run.mjs caddy
node scripts/summary-proxy/run.mjs nginx
node scripts/summary-proxy/run.mjs traefik
```

Run the integration commands one at a time. They use the same isolated
subnets. The default without an argument is Traefik. Each test currently
exits 1. Check the individual assertions and cleanup before comparing
results. The log parser unit tests run without Docker and should exit 0.

The runner builds the checkout, pins the proxy and database by digest, and
prints those references and the local app image ID. Image pulls and builds
may need network access. The test services use only internal networks, with
no port publishing, Docker socket, existing database or external DNS.
Use the runner, not a standalone Compose invocation. It creates a random
project, credentials, temporary TLS files and a new volume. Closing the
route, stopping the app or DB and injecting an audit failure affect only
that project. Normal exit removes the project, temporary image and files.
If interrupted, check for leftover resources with the matching random
`dorack-proxy-` project prefix. Never upload raw logs or resolved Compose
configuration.

`verify.mjs` drives the contract using private client pipes. The runner
uses a product-specific Compose overlay, lifecycle actions and log parser.
Each edge rejection is checked against status evidence from a quiet, isolated
request sequence. Keep native errors separate from the access record order
and scan the complete log for markers. Unrecognized output stops the test.
A failed assertion gives a nonzero exit even for a known limitation. An
interrupted sequence leaves later checks unverified. Never use a successful
test as evidence for other products, protocols or live installations.

## Caddy 2.11.9 Alpine · HTTP/1.1

The stock [2.11.9 release](https://github.com/caddyserver/caddy/releases/tag/v2.11.9)
uses a static test certificate, two bound addresses and no admin API,
automatic certificate management or HTTP redirect. The proxy mount is
read-only. Access records label an edge rejection explicitly. Forwarded
responses record the upstream status in the response handler. A connection
failure has no upstream response and needs independent error evidence.
A missing origin field alone never proves a local denial.

| Check | Result for this fixture |
| --- | --- |
| 1. Transport | Pass. Client trust and name checks, plaintext 400 without redirect, no direct or opposite-listener access. |
| 2. Routes | Pass. Check the original URI in addition to the dedicated address and Host with port. The repeated separator returned 404 at the edge. The app rejected queries and bodies with 400. |
| 3. Authentication | Pass. Mixed proxy credentials stopped at the edge. Duplicate and other mixed credentials were rejected by the app without successful audit or key use. Peer and source limits passed. |
| 4. API | Pass. The six counts matched the preview. Error codes, response headers and audit rollback survived response handling. |
| 5. Limits and access | Pass. 6 successes and 6 throttled, independent key limits, no reads after revocation, expiry or archive. |
| 6. Logs | **Fail.** While the app was stopped, the 502 runtime error message contained the upstream address. The path, query, host, client and credential markers were absent from the runtime errors. App, database and audit scans passed. |
| 7. Emergency stop | Pass. Initially closed. Removing the allow file during DB downtime blocked the very next request on the same socket and on a new connection. Recovery and review did not reopen it. Management health stayed reachable. |

[Access log filtering](https://caddyserver.com/docs/caddyfile/directives/log#filter)
and [runtime logging](https://caddyserver.com/docs/caddyfile/options#log)
are separate. The stock field filter cannot remove the core `msg` field.
The runner checks the message of the actual outage event and all raw log
output without printing either. Do not discard errors to pass the check.

## Nginx 1.30.9 Alpine · HTTP/1.1

The [stable build](https://nginx.org/en/download.html) was selected against
the [security advisories](https://nginx.org/en/security_advisories.html)
at test time. One proxy, separate listeners, single upstream IP and a
read-only bind mount. The cleartext upstream hop stays in the isolated
test network. The scope exclusions below apply to all three products.

| Check | Result for this fixture |
| --- | --- |
| 1. Transport | Pass. Certificate and name checks, plaintext 400 without redirect, clients isolated from upstream and opposite listener. |
| 2. Routes | Pass. Check the original `$request_uri` as well as the normalized location and preserve the URI upstream. A repeated separator with an approved key returned 404 without an upstream request. Queries and bodies reached the application and returned 400. |
| 3. Authentication | Pass. The proxy rejected duplicate Authorization with 400 and mixed proxy credentials with 404. Cookie, Origin and extra API key returned 401 at the application. No successful audit or key use. Source limits and untrusted peer checks passed. |
| 4. API | Pass. Six counts matched the preview, error responses and headers survived forwarding, failed audit returned 503 without marking the key used. |
| 5. Limits and access | Pass. 6 successes and 6 throttled, independent keys, revoked, expired and archived scopes blocked. |
| 6. Logs | **Fail.** Access records contained only status fields. On a 504, the native error log contained the path, query, host, client and upstream address markers. No credential marker was found in the exercised cases. Application, database and audit scans passed. |
| 7. Emergency stop | Pass. Initially closed. The host runner alone controls the allow file. With the DB stopped, its removal blocked the next request on the same TLS socket and a fresh connection. Recovery, approval review and a separate reload did not open the route. |

The file check runs on every summary request with file caching off. The runner
checks visibility inside the proxy before the first denial probe. The
[graceful reload](https://nginx.org/en/docs/control.html) observation is
separate from that check. Reconnecting after reload cannot establish
that a previously open connection was blocked.

Keep the [native error stream](https://nginx.org/en/docs/ngx_core_module.html#error_log)
available for inspection. The test uses a short upstream connect timeout
to induce a response before the probe deadline. Filtering out the affected
lines or disabling error output does not establish safe logging.

## Traefik 3.8.2 · file provider · HTTP/1.1

One proxy, two separate TLS listeners and one trusted upstream address.
The HTTP hop to the app is inside the test network only. No shared cache,
tracing exporter or live certificates. HTTP/2, HTTP/3, multi-hop forwarding,
orchestrator ingress and protection of cross-host traffic are untested.

| Check | Result for this fixture |
| --- | --- |
| 1. Transport | Pass. Verified trust and hostname, rejected plaintext without redirect, no client route to the app or opposite listener. |
| 2. Routes | **Fail.** With a valid approved key, a repeated separator was normalized before the exact path check and returned 200. Unrelated routes and opposite hosts stopped at the edge. Query and body were rejected by the app. |
| 3. Authentication | Pass. Reject mixed proxy credentials at the router before forwarding strips the header. Duplicate and mixed credentials produced no successful audit. Two client source buckets were independent. The untrusted upstream peer was denied. |
| 4. API | Pass. Exact six-count preview, application 400/401/403/404/405/429/503, no-store and status-specific headers. Audit failure rolled back key use. |
| 5. Limits and access | Pass. 12 concurrent calls gave 6 successes and 6 rate limits. A second key stayed usable. Revocation, expiry, archive and pause denied the next read. |
| 6. Logs | Pass. Checked proxy access and error output including an upstream outage, app and DB output, and audit rows for fixture secrets, summary URL, address, node and payload markers. A key ID remains in the audit as a foreign key and in management paths. It is distinct from the credential. |
| 7. Emergency stop | Pass. App pause and independent route removal blocked new and reused connections. Management health remained reachable. Restoring the DB and reviewing access did not reopen the proxy. |

Keep [path sanitization](https://doc.traefik.io/traefik/reference/install-configuration/entrypoints/)
enabled. The [path matcher](https://doc.traefik.io/traefik/reference/routing-configuration/http/routing/rules-and-priority/)
alone cannot enforce the original-path requirement in this configuration.
The failed request still required an approved key. Use a separate design
review before changing the TLS termination point or the contract.
