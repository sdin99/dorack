# Status summary proxy contract

**Test fixture only. The tested Traefik configuration fails the original-path
requirement. Do not deploy it.** External reads remain off by default.

Run from the repository root with Node 22, Docker Compose with Linux
containers, and OpenSSL 3 or newer on PATH (or set `OPENSSL` to its executable).
The test was run with Docker Desktop. Use a local, disposable Docker context
with the three documentation subnets free. The proxy runs as UID 1000 and
needs read access to the temporary, bind-mounted test key.

```sh
node scripts/summary-proxy/run.mjs
```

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
supplies product-specific lifecycle actions and the edge 404 signature.
A failed assertion gives a nonzero exit even for a known limitation. An
interrupted sequence leaves later checks unverified. Never use a successful
test as evidence for other products, protocols or live installations.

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
