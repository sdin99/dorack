# AI connections

Open **Settings → AI connections** (`/settings/mcp`). Remote MCP is the first option.
The server starts with external access disabled. You can preview a selection
without creating a connection or contacting an AI provider.

## Choose what to share

1. Choose a parent to include it and its descendants. Narrow the results by
   type or search for a name or ID. Add the matching nodes together. Repeat
   with another branch, or remove only the matching nodes.
2. Show selected nodes only and check the list. New descendants are excluded.
   Select a duration of up to 30 days.
3. Preview the six counts returned by `get_status_summary`. The tool accepts
   no arguments. Node IDs, names, topology, addresses and runbooks stay in
   Dorack. A single node or overlapping groups can still reveal individual
   states. The AI provider may process and retain results.
4. Start an actual request from the client. Verify the callback in Dorack,
   choose the scope for that request, review the counts and reauthenticate.
   The preview on its own grants nothing. Decline unexpected requests.
   A loopback callback identifies a local process only.

## Preview a runbook privately

Open a runbook and choose **Versions & AI sharing**. The preview works with
external access disabled. There is no runbook tool in either MCP transport.

1. Review the working copy and choose **Confirm version**. Autosave and Git
   continue to update the working file. The confirmed snapshot, the SHA-256
   of its Markdown body and the ordered code block hashes stay in PostgreSQL.
2. From the latest confirmed version, choose **Choose sections**. Start with
   an empty selection. Edit the title and the plain text of up to 50 sections.
   Review names, addresses and credentials yourself. Automatic checks catch
   only some patterns. Code, links and attachments are excluded. Documents
   containing raw HTML cannot be prepared.
3. Choose **Test sharing scope**. Try a word you left out, then clear the
   search to inspect every field in the proposed copy. The test runs inside
   Dorack. **Save copy** stores one preparation per account for this runbook.
   Saving gives no AI client access. Use **Delete copy** to remove it.

Confirming a new version clears all preparations for that runbook. Changing
a node association can block a preview until you review and confirm the new
working copy. Deleting the runbook, including a file removal picked up by
the watcher, deletes its history and preparations. Back up both PostgreSQL
and the runbook directory. Git alone holds no confirmed versions or preparations.

## Connect AI with Compose

Start with the [private installation](README.md#docker-compose-on-one-computer).
The base file ignores MCP settings. Adding the optional file enables the
external listener and secure cookies together. Review existing restricted
keys first. Both features share the listener and emergency stop.
Check [proxy limitations and logging](scripts/summary-access.md#proxy-https)
before enabling access. If you do not have a trusted proxy, see
[direct HTTPS](scripts/summary-access.md#direct-https) for the server settings.

1. Set up two HTTPS hostnames on a trusted reverse proxy. Route the private
   management site to the local app at `127.0.0.1:18301`. Verify that you can
   reach the site over HTTPS before switching. After the switch, use that
   HTTPS address to sign in. Plain HTTP will no longer carry the session.
2. On the separate MCP hostname, forward only the seven paths under
   [Operator setup](#operator-setup) to the same app. Keep management routes
   and the summary API blocked there. A local client can use private HTTPS.
   Claude's web connector needs an address reachable from Anthropic.
3. Edit the existing `~/.dorack/compose.env`. Uncomment and replace these
   three values. Use the exact source address of the proxy connection seen
   by the container. Only use a proxy you control that replaces both
   forwarding headers. Do not trust a shared gateway when untrusted clients
   can also connect through it.

```ini
SORACK_MCP_UI_ORIGIN=https://admin.example.com
SORACK_SUMMARY_HOST=mcp.example.com
SORACK_SUMMARY_TRUSTED_PROXY_IP=192.0.2.10
```

Apply the two files together from the checkout. Use the same project name
as the original installation. No new ports are published.

```sh
docker compose -p dorack --env-file "$HOME/.dorack/compose.env" -f compose.test.yaml -f compose.mcp.yaml up -d --build --wait
```

In **Settings → AI connections**, check that the address matches the MCP
hostname. Verify discovery and access as described below before approving
a client. If the address is missing, check the server settings. A 404 on
discovery can also indicate a wrong Host or proxy peer.

To turn off access, use emergency stop, remove the proxy route and repeat
the original Compose command with only `compose.test.yaml`. Keep the
project name and volumes. If continuing to use management HTTPS, also set
`SORACK_COOKIE_SECURE=true` in the settings file.

## Operator setup

Use a separate HTTPS hostname for MCP. The browser needs access to the
management site. Only the MCP client needs access to the MCP hostname.
A cloud connector must be able to reach that hostname from the provider's
network. For private networks, prefer a client running on that network.

Example for a trusted reverse proxy, using documentation values only

```ini
SORACK_SUMMARY_API_ENABLED=true
SORACK_SUMMARY_HOST=mcp.example.com
SORACK_SUMMARY_TRANSPORT=proxy
SORACK_SUMMARY_TRUSTED_PROXY_IP=192.0.2.10
SORACK_COOKIE_SECURE=true
SORACK_MCP_UI_ORIGIN=https://admin.example.com
```

Set a strong, persistent `SORACK_AUTH_SECRET` through the deployment's secret
store. Empty values and published example secrets disable the external
listener. Keep the same secret on every replica and across restarts.
Use the exact UI origin without a path or trailing slash. Keep the
management site private. The loopback test Compose file intentionally leaves
the external listener off.

- Preserve the original Host. Restrict backend access to the trusted proxy.
  Replace incoming forwarding headers with one `X-Forwarded-Proto: https` and
  one `X-Forwarded-For` containing the client IP. Disable request body,
  authorization, query string and redirect logging. Disable caching.
  Forward `Authorization`, `Content-Type`, `MCP-Protocol-Version`, `Mcp-Method`
  and `Mcp-Name` unchanged when supplied by the client.
- On the external host route only `/mcp`, `/oauth/register`, `/oauth/authorize`,
  `/oauth/token`, `/.well-known/oauth-authorization-server` and
  `/.well-known/oauth-protected-resource` with and without the `/mcp` suffix.
  Review existing restricted keys before enabling the shared listener.
  Keep `/api/v1/status-summary` blocked at the proxy unless intended.
- The existing direct TLS listener also works with a separate hostname.
  It exposes the restricted summary path too. Check its certificate and
  network policy before enabling it.
- Check that discovery returns the expected HTTPS issuer, an unauthenticated
  MCP call returns 401, and management paths on the MCP host return 404.

## Connect a client

The examples assume the endpoint shown in Settings is
`https://mcp.example.com/mcp`. Check for an existing entry first. Setup prompts
for terminal clients leave out the endpoint and credentials. Enter the URL
directly in the client. Never paste passwords, API keys, approval URLs or
tokens into chat.

- **Claude connector** — add the URL as a custom connector with OAuth and
  automatic registration (DCR).
- **Codex CLI** — run `codex mcp add dorack --url https://mcp.example.com/mcp`
  followed by `codex mcp login dorack`. Use the same Codex profile for login
  and queries. If the client retries after you decline, cancel the CLI or
  decline the new request too.
- **Claude Code** — run `claude mcp add --transport http dorack https://mcp.example.com/mcp`
  and authenticate through `/mcp`.

Dorack supports stateless Streamable HTTP with JSON responses,
public clients using dynamic registration, one exact redirect URI, S256 PKCE,
state and the exact MCP resource URL. Redirects are limited to the Claude
callback or a supported HTTP loopback callback on a high port. Browser
cross-origin requests, cookies on the external host, client secrets and
client metadata URL registration are unsupported. Check compatibility with
your client version before rollout. Integration tests use local clients.

For a first question, ask “Check the approved Dorack summary once. How many
nodes have errors or warnings?” The tool returns only counts.

### Check an MCP connection

Clients using MCP `2026-07-28` can call `server/discover`, `tools/list` and
`tools/call` with per-request metadata. All three require a live grant on
the remote endpoint. Clients using `2025-11-25`, `2025-06-18` or `2025-03-26`
can still start with `initialize`. Both paths expose the same single tool.

| Response from `/mcp` | What to check |
| --- | --- |
| 400 · `-32020` | Check that the version and method headers match the JSON body. A tool call also needs a matching `Mcp-Name`. Check for duplicate or stripped headers at the proxy. |
| 400 · `-32022` | Select a revision from the supported versions in the response. |
| 400 · `-32602` | Check the client capabilities in `params._meta` for 2026 requests. Pass no arguments to `get_status_summary`. |
| 401 | Sign in or check whether the grant expired, was paused or was revoked. |
| 405 | Send a POST. Dorack does not open a standalone GET stream. |
| 415 | Send JSON with `Content-Type: application/json`. |

Use the status and error code for diagnosis. Keep tokens, headers and
request bodies out of logs and support messages.

## Optional PC adapter

The standalone [PC adapter](web/public/dorack-pc.mjs) includes its
[Apache 2.0 license](LICENSES/Apache-2.0.txt) in the downloaded file.
The remote MCP server is part of Dorack under [AGPL-3.0-only](LICENSE).
See [source availability for operators and clients](LICENSING.md).

For a client that launches stdio tools, download `dorack-pc.mjs` from Settings.
Use Node.js 22 or newer. Set the program to `node` and supply two separate
arguments, the absolute script path and the HTTPS MCP URL. The adapter needs
the same server as remote clients. It opens the local browser on the first
tool call. Approve there and ask again to read the summary.

Credentials live in process memory. Restarting requires approval again.
Closing the process does not revoke the server grant. The certificate-based
device enrollment demo is separate and has no effect on permissions.

## Stop access

Open **My connections** to pause or permanently revoke a grant. Reconnecting
requires a fresh approval. Emergency stop also invalidates restricted keys
and pending requests. Unlocking new requests leaves old grants stopped.
Requests expire in ten minutes, authorization codes in one minute and access
tokens in at most five minutes. Refresh tokens rotate on use. Reuse revokes
the connection. Removing the listener configuration disables access. Use
emergency stop first to invalidate existing approvals before reconfiguration.
