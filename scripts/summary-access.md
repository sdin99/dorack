# External status summary

External reads are off by default. The local test Compose file does not pass
the server settings through. Choose one transport at startup. Both require
`SORACK_SUMMARY_API_ENABLED=true`, a stable private `SORACK_AUTH_SECRET`,
the client-facing `SORACK_SUMMARY_HOST` and explicit per-key approval.
Only restricted summary keys participate in this feature. Pausing these reads
does not revoke sessions or block existing general automation keys.

## Direct HTTPS

Set `SORACK_SUMMARY_TRANSPORT=direct` and leave
`SORACK_SUMMARY_TRUSTED_PROXY_IP` unset. No proxy or DNS provider credentials
are needed. Only the summary API is served on this socket. Keep the existing
management listener private. It still speaks HTTP and cannot serve summary
requests in this mode, even if a caller supplies forwarding headers.

| Setting | Example | Meaning |
| --- | --- | --- |
| `SORACK_SUMMARY_HOST` | `summary.example.com:8443` | Expected HTTPS authority with the public port when different from 443 |
| `SORACK_SUMMARY_TLS_BIND` | `127.0.0.1` | Numeric listen address, loopback by default |
| `SORACK_SUMMARY_TLS_PORT` | `8443` | Local listener port, defaults to 8443 and must differ from the management port |
| `SORACK_SUMMARY_TLS_DIR` | `/run/secrets/summary-tls` | Absolute, read-only certificate directory on the server |

The management hostname may be shared on a different port in direct mode.
For a port mapping from external 443 to internal 8443, omit the port in
`SORACK_SUMMARY_HOST` and keep `SORACK_SUMMARY_TLS_PORT=8443`. The default
bind address is local to the container. Select the interface and any port
mapping explicitly. The application never publishes container ports.

Provide a leaf-first PEM chain in `fullchain.pem` and a matching unencrypted
PEM private key in `privkey.pem`. Keep both out of the checkout and restrict
access to the service account. Each file is limited to 256 KiB. The server
checks the DNS or IP SAN, key match, certificate dates and links between the
supplied certificates. The client must validate the chain against its trust
store. See [Node X509 checks](https://nodejs.org/docs/latest-v22.x/api/crypto.html#x509checkhostname-options).

Files are loaded once at startup. Restart after replacing them. Invalid
configuration, unreadable files, failed validation or bind errors leave
management available with a short diagnostic under Settings → API keys.
When the loaded chain expires the summary listener closes. No fallback to
plaintext or proxy mode occurs. The emergency stop survives a restart.
Pause and review approved keys before changing the hostname or transport.

## Proxy HTTPS

- Use `SORACK_SUMMARY_TRANSPORT=proxy` (default), a dedicated authority such
  as `summary.example.com` and one exact `SORACK_SUMMARY_TRUSTED_PROXY_IP`.
  Leave direct TLS settings unset. Missing settings keep reads off.
  Reserve the entire configured hostname for this one endpoint, even when
  reads are disabled. Never assign the management hostname here.
- In this mode the server listens on HTTP. Terminate HTTPS at a trusted
  proxy, validate the certificate and name at the client, and protect the
  upstream connection against disclosure. Restrict direct network access
  to the application. Keep administration on a separate protected route.
  Do not send credentials to plaintext listeners or follow redirects.
- Forward only the dedicated Host and exact path `/api/v1/status-summary`.
  Preserve Host. Do not use the normal UI catch-all on that hostname.
  On the UI hostname exclude the summary endpoint. Replace forwarded
  protocol and client IP from the trusted connection. Send one
  `X-Forwarded-Proto` value of `https` and one IP in `X-Forwarded-For`.
  Do not trust client-provided forwarding headers.

## Common HTTPS contract

- Only GET with one restricted Bearer key is supported. Reject ambiguous
  credentials before any merging or dropping of duplicate headers. Preserve
  method, errors, `Cache-Control: no-store`, `WWW-Authenticate`, `Allow`
  and `Retry-After`. Do not cache responses. Exclude credentials, original
  URLs, client addresses, bodies and raw errors from logs and traces.
- The app rate limits before authentication per process (60 per source and
  300 total per rolling minute). Each approved key has a separate shared
  limit of six attempts per rolling minute in PostgreSQL.

## Emergency controls

In Settings → API keys, choose **Pause all external reads** and confirm.
The stop is shared by processes using the same database. It persists across
restarts. Every process must run the version with migration 0013 and the
stop check. Keep the ingress closed during upgrades and rollbacks. Older
builds do not honor the database stop.

Pausing blocks new approvals and prevents successful reads from committing
after the stop. A response already committed may still arrive. The latest
stop and resume store an administrator ID and database timestamp, independently
of per-key read logging. Key previews and revocations remain available.
Use **Review access** before resuming. Revoke suspect keys first. A changed
list, new stop, different session or expired confirmation requires a new
review. A server setting alone cannot clear a database stop.

If the control store is unavailable, requests fail closed. A failed stop
request does not establish a durable stop. Block the direct port at the network
boundary or close the proxy route, verify denial on existing and new connections, restore the database,
then confirm the stop and review keys before opening the route.

## Disposable tests

Run `test-external-summary.mjs` on stdin from the app image's working
directory in a fresh isolated Compose project with no published ports, a
disposable PostgreSQL database named `summary_c1_test`, health collection
disabled, synthetic credentials and `SUMMARY_TEST=disposable`. The suite
temporarily changes constraints and renames a table to simulate outages.
Never run it on shared data.

For the additional HTTPS test, create a temporary directory outside the
checkout and copy `scripts/test-summary-https.mjs` there. From that directory
generate a short-lived self-signed certificate with OpenSSL 3.

```sh
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -noenc \
  -days 1 -subj "/CN=summary.example.com" -addext "subjectAltName=DNS:summary.example.com,IP:192.0.2.20" \
  -addext "basicConstraints=critical,CA:FALSE" \
  -keyout key.pem -out cert.pem
```

To include direct HTTPS, copy `scripts/test-summary-direct.mjs` into the same
temporary directory. Prepare the following fixtures there before mounting
the directory. Use OpenSSL with the `x509 -not_before` and `-not_after`
options. Keep the temporary directory private and make sure the container's
test user can read the files.

```sh
for dir in direct mismatch bad-chain expired
do
  mkdir "$dir"
  cp cert.pem "$dir/fullchain.pem"
  cp key.pem "$dir/privkey.pem"
done
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:prime256v1 -out mismatch/privkey.pem
cat cert.pem >> bad-chain/fullchain.pem
openssl x509 -in cert.pem -signkey key.pem -not_before 20230101000000Z \
  -not_after 20230102000000Z -out expired/fullchain.pem
```

Mount just this directory read-only at `/test-input` and set
`SUMMARY_TEST_HTTPS=true` for the test proxy and `SUMMARY_TEST_DIRECT=true`
for the native listener. The TLS tests use container loopback and trust
the certificate only for the test client. They use no external DNS.
Discard the temporary keys, certificates and test
volumes afterward. This checks the common contract. Actual proxy versions,
upstream confidentiality, network isolation and logging configuration must
be checked separately for each installation.
