# External status summary

External reads are off by default. The local test Compose file does not pass
the server settings through. Leave the management UI on a separate hostname.
Only restricted summary keys participate in this feature. Pausing these reads
does not revoke sessions or block existing general automation keys.

## Common HTTPS contract

- The server reads `SORACK_SUMMARY_API_ENABLED`, `SORACK_SUMMARY_HOST`,
  `SORACK_SUMMARY_TRUSTED_PROXY_IP` and `SORACK_AUTH_SECRET` at startup.
  Enabling requires the literal value `true`, a dedicated authority such as
  `summary.example.com` (optional non-default port), one trusted peer IP and
  a stable private authentication secret. Missing settings keep reads off.
  Reserve the entire configured hostname for this one endpoint, even when
  reads are disabled. Never assign the management hostname here.
- In this version the server listens on HTTP. Terminate HTTPS at a trusted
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
request does not establish a durable stop. Close the summary route at the
proxy, verify denial on existing and new connections, restore the database,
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
  -days 1 -subj "/CN=summary.example.com" -addext "subjectAltName=DNS:summary.example.com" \
  -keyout key.pem -out cert.pem
```

Mount just this directory read-only at `/test-input` and set
`SUMMARY_TEST_HTTPS=true` for the disposable app test. The fixture listens
on container loopback, trusts the certificate only for the test client and
uses no external DNS. Discard the temporary key, certificate and test
volumes afterward. This checks the common contract. Actual proxy versions,
upstream confidentiality, network isolation and logging configuration must
be checked separately for each installation.
