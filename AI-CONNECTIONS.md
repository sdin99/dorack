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

## Runbook access

A summary client keeps its original `/mcp` resource. A runbook client uses
`https://mcp.example.com/mcp/runbooks` (OAuth scope `runbooks`). The resources
have separate discovery, approval and token audiences. Never substitute a
summary token or an API key. The optional PC adapter handles
status counts only.

1. Select **Status summary + runbooks** in the client setup. Start a new
   connection from the client. Check the callback, nodes and expiry. At
   first the connection has only the status tool.
2. Under **My connections → Runbook permissions**, enable search and reading,
   creation or editing. Editing depends on reading. For each write operation,
   select **Off**, **Propose** or **Save directly**. All start off.
   **Save directly** skips review in Dorack. Your AI app may still ask
   for confirmation. A non-interactive client may stop before sending the
   request. Confirm the individual action in the client when prompted.
3. Narrow the approved nodes if needed. Every linked node, including inline
   mentions, must be in scope. Unbound documents are ineligible. Preview
   the titles and text and check **Always exclude** for any exceptions.
   Reauthenticate to apply. Refresh the client's tool list after changes.
4. Under **AI change history**, inspect proposals and accept or reject them.
   Direct saves immediately update the working file and database. Undo an
   edit while its saved revision is still current. Remove an unwanted new
   runbook through the standard, human-operated Runbooks screen.
5. **Disable runbook access** leaves status counts available. Pausing,
   revoking, expiring or stopping the connection also stops runbook calls.

**What the client sees.** The projection follows saved working drafts.
Confirming a version is optional and independent. By default only the
documents reviewed on application are included. Edits to those documents
are reflected on later reads. Automatic inclusion also covers eligible
future documents in the chosen nodes. Exclusions win. Scope and document
identity use persistent identifiers, so reusing a name does not transfer
a pinned grant.

For an applied creation, check `searchInclusion` before looking for the
new document. With `automatic`, search includes it while it meets the scope
and content checks. With `review_required`, the owner must enable reading
if needed, preview the document and reapply permissions to include it.
A missing search result alone is never a reason to create another copy.

The projection exposes titles and plain text. It omits code, links and
attachments, skips unsupported HTML and checks for known node names and
some sensitive patterns. Automated checks can miss secrets. Review the
preview, exclude private documents and consider provider retention before
allowing access. Drafts over 128 KiB and projections over 32,000 characters
are skipped. Files must match their indexed drafts. AI text is untrusted
input. Dorack never runs commands or exposes a delete tool.

| Tool | Inputs and behavior |
| --- | --- |
| `search_runbooks` | Optional `query` and decimal string `offset`. Returns at most 20 titles with opaque references and a `next` offset. |
| `read_runbook` | A current `ref` from search. Returns the title and visible sections. |
| `create_runbook` | Plain `title` and `text`, with blank lines between paragraphs. Creates a planned task linked to every selected runbook node. |
| `update_runbook` | Current `ref`, exact `before` and replacement `after`. Changes one unique, plain, top-level paragraph. Search again after edits or permission changes. |

Both writes require the advertised `mode` (`propose` or `direct`) and a
unique `request_id` of 8–80 letters, digits, underscores or hyphens.
A `pending` proposal awaits review. An `applied` change has been saved.
Never retry a write automatically. If the outcome is unclear, check
**AI change history** and the latest document first. For an intentional
retry of the same request, keep the original ID and payload.

The shared limit is six calls per minute
per connection. The change history stores proposed text and previous
paragraphs in PostgreSQL, including after a connection is revoked. Tool
audit entries contain the connection, operation and time for 30 days.
Back up the database and the runbook directory together.

The runbook reader's **Version history** keeps confirmed snapshots and
SHA-256 values. Legacy private preparations are never served by these tools.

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
2. On the separate MCP hostname, forward only the required paths under
   [Operator setup](#operator-setup) to the same app. Keep management routes
   and the summary API blocked there. A local client can use private HTTPS.
   Claude's web connector needs an address reachable from Anthropic.
3. Edit the existing `~/.dorack/compose.env`. Uncomment and replace these
   three values. Use the exact source address of the proxy connection seen
   by the container. Only use a proxy you control that replaces both
   forwarding headers. Do not trust a shared gateway when untrusted clients
   can also connect through it.

```ini
DORACK_MCP_UI_ORIGIN=https://admin.example.com
DORACK_SUMMARY_HOST=mcp.example.com
DORACK_SUMMARY_TRUSTED_PROXY_IP=192.0.2.10
```

Apply the two files together from the checkout. Use the same project name
as the original installation. No new ports are published.

```sh
docker compose -p dorack --env-file "$HOME/.dorack/compose.env" -f compose.test.yaml -f compose.mcp.yaml up -d --build --wait
```

In **Settings → AI connections**, check that the address matches the MCP
hostname. Verify discovery and access as described below before approving
a client. If the page is not ready to connect, open each item it lists for
the setting to change, then restart the server. Setup can be copied only
when it is ready. A 404 on discovery can also indicate a wrong Host or
proxy peer.

To turn off access, use emergency stop, remove the proxy route and repeat
the original Compose command with only `compose.test.yaml`. Keep the
project name and volumes. If continuing to use management HTTPS, also set
`DORACK_COOKIE_SECURE=true` in the settings file.

## Operator setup

Use a separate HTTPS hostname for MCP. The browser needs access to the
management site. Only the MCP client needs access to the MCP hostname.
A cloud connector must be able to reach that hostname from the provider's
network. For private networks, prefer a client running on that network.

Example for a trusted reverse proxy, using documentation values only

```ini
DORACK_SUMMARY_API_ENABLED=true
DORACK_SUMMARY_HOST=mcp.example.com
DORACK_SUMMARY_TRANSPORT=proxy
DORACK_SUMMARY_TRUSTED_PROXY_IP=192.0.2.10
DORACK_COOKIE_SECURE=true
DORACK_MCP_UI_ORIGIN=https://admin.example.com
```

Set a strong, persistent `DORACK_AUTH_SECRET` through the deployment's secret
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
  For optional runbook access also forward `/mcp/runbooks` and
  `/.well-known/oauth-protected-resource/mcp/runbooks`.
  Review existing status summary API keys before enabling the shared listener.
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
can still start with `initialize`. Both versions expose the same tools for a given permission set.

| Response from `/mcp` or `/mcp/runbooks` | What to check |
| --- | --- |
| 200 · `result.isError: true` | The runbook tool could not complete the request. Check permissions, refresh the tool list and review the current document and AI change history. This response hides whether a document exists. |
| 400 · `-32020` | Check that the version and method headers match the JSON body. A tool call also needs a matching `Mcp-Name`. Check for duplicate or stripped headers at the proxy. |
| 400 · `-32022` | Select a revision from the supported versions in the response. |
| `-32602` · 400 or legacy 200 | Check tool names and arguments against the latest tool list. Check client capabilities in `params._meta` for 2026 requests. Pass no arguments to `get_status_summary`. |
| 401 | Sign in or check whether the grant expired, was paused or was revoked. |
| 405 | Send a POST. Dorack does not open a standalone GET stream. |
| 415 | Send JSON with `Content-Type: application/json`. |
| 429 | The connection reached its call limit. Wait for the limit to reset before making a new request. |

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
requires a fresh approval. Emergency stop also invalidates status summary API keys
and pending requests. Unlocking new requests leaves old grants stopped.
Requests expire in ten minutes, authorization codes in one minute and access
tokens in at most five minutes. Refresh tokens rotate on use. Reuse revokes
the connection. Removing the listener configuration disables access. Use
emergency stop first to invalidate existing approvals before reconfiguration.
