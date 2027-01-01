# AI connections

This page is the reference for the MCP and OAuth endpoints. To set up the server and connect an app, follow the guide:
[English](https://dorack.dev/docs/ai/) · [한국어](https://dorack.dev/ko/docs/ai/).

## Tokens on the management hostname

`POST /mcp` on the address of the web interface accepts tokens that an administrator creates in **Settings → AI
connections**. It offers all the tools that the connection is allowed to use. It needs `DORACK_COOKIE_SECURE=true`, except
on `localhost`, and none of the settings below.

- The token goes into `Authorization: Bearer <token>` only. Requests with a cookie, an `Origin` or an `x-api-key` header
  are refused.
- Without a usable token on the server, the path returns `404`. A wrong, expired or stopped token gets `401` with a plain
  `WWW-Authenticate: Bearer`. This address offers no OAuth discovery.
- PostgreSQL keeps the SHA-256 hash of the token, the time of the first request, and the IP address of the last one. The IP
  address is left out when an unlisted proxy forwarded the request. See
  [`DORACK_TRUSTED_PROXIES`](https://dorack.dev/docs/configuration/).
- A token lasts 7, 30 or 90 days. Renewing it keeps the nodes and the permissions and ends the earlier token.

The MCP hostname below accepts the same tokens, on both of its paths.

## Operator setup

OAuth and API keys are off by default. They need a separate hostname for MCP, a persistent `DORACK_AUTH_SECRET`,
`DORACK_COOKIE_SECURE=true` and the settings in
[Environment variables](https://dorack.dev/docs/configuration/#ai-connections-and-api-keys). Empty values and published
example secrets keep it off. Use the same secret on every replica.

Forward only these paths on the MCP hostname:

| Path | Use |
| --- | --- |
| `/mcp` | Status summary |
| `/mcp/runbooks` | Status summary, monitoring, runbooks and nodes |
| `/oauth/register`, `/oauth/authorize`, `/oauth/token` | Registration, approval and tokens |
| `/.well-known/oauth-authorization-server` | Discovery |
| `/.well-known/oauth-protected-resource`, also with `/mcp` or `/mcp/runbooks` appended | Discovery |

The proxy must meet these requirements:

- Keep the original `Host`. Replace incoming forwarding headers with one `X-Forwarded-Proto: https` and one
  `X-Forwarded-For` with the client IP.
- Pass `Authorization`, `Content-Type`, `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name` unchanged.
- Do not log request bodies, authorization headers, query strings or redirects. Do not cache.
- Only the trusted proxy may reach the backend. `DORACK_SUMMARY_TRUSTED_PROXY_IP` is the exact source address that the
  container sees. Do not trust a shared gateway that other clients can also connect through.
- Keep management paths blocked. Forward `/api/v1/status-summary` only if you use
  [API keys](https://dorack.dev/docs/api/). Both features share the hostname and the emergency stop.

[Direct HTTPS](scripts/summary-access.md#direct-https) also works with a separate hostname. It serves the status summary
path too.

After setup, discovery returns the expected HTTPS issuer, an MCP call without a token returns `401`, and management
paths on the MCP hostname return `404`. A `404` on discovery means a wrong `Host` or a wrong proxy address.

To run it [from source](DEVELOPMENT.md#build-and-run-the-image), put the three addresses in `~/.dorack/compose.env` and
add `-f compose.mcp.yaml` after `-f compose.test.yaml`.

## Tools

| Tool | Inputs and behavior |
| --- | --- |
| `get_status_summary` | No arguments. Returns the six status counts of the approved nodes. |
| `list_servers` | Optional `offset`. Returns 50 of the allowed nodes at a time with their names, types and status, and their current values if usage is allowed. |
| `get_usage_history` | `server`, a name from `list_servers`, and optional `from` and `to`. Returns up to 60 points for CPU, memory, disk and network. The default is the last 24 hours. |
| `list_events` | Optional `server`, `from`, `to` and `offset`. Returns 20 events at a time, the latest first. The default is the last 7 days. |
| `get_report` | `report` (`week` or `month`) and an optional `day` in it, and `offset` for more servers. Returns the part about the allowed nodes. The default is the latest one. |
| `search_runbooks` | Optional `query` and decimal string `offset`. Returns at most 20 titles with opaque references and a `next` offset. |
| `read_runbook` | A current `ref` from search. Returns the title and visible sections. |
| `create_runbook` | Plain `title` and `text`, with blank lines between paragraphs. Creates a planned task linked to every selected runbook node. |
| `update_runbook` | Current `ref`, exact `before` and replacement `after`. Changes one unique, plain, top-level paragraph. Search again after edits or permission changes. |
| `list_nodes` | Optional `offset`. Returns 50 of the allowed nodes at a time with name, type, place, tags, whether an agent is connected, and the `version` that a change needs. |
| `add_nodes` | `nodes`, 1 to 20 of `name`, `type` and optional `place`, `ip` and `tags`. A place is a name from `list_nodes` or of another node in the request. |
| `update_nodes` | `nodes`, each with `node`, its `version` and what changes: `name`, `place`, `ip` or `tags`. |
| `delete_nodes` | `nodes`, each with `node` and its `version`. Moves them to the archive. |
| `install_agents` | `nodes`, each with `node` and `os` (`linux` or `windows`). With `direct`, returns one install command for each server. |
| `check_node_request` | `request_id` of an earlier request. Returns how far each of its nodes is. |

`/mcp` offers `get_status_summary` only. `/mcp/runbooks` adds the monitoring, runbook and node tools that the owner has allowed. The two
resources have separate discovery, approval and OAuth token audiences, and neither accepts an API key. A connection with a
token gets all of its tools on `/mcp` too.

Both runbook writes require the advertised `mode` (`propose` or `direct`) and a unique `request_id` of 8–80 letters, digits,
underscores or hyphens. `pending` means the proposal awaits review, and `applied` means the change was saved. Do not retry
a write automatically. If the outcome is unclear, check **AI change history** and the document first. To repeat the same
request on purpose, keep the original ID and payload.

After an applied creation, check `searchInclusion` before looking for the new runbook. With `automatic`, search includes
it while it meets the scope and content checks. With `review_required`, the owner has to review it and apply the
permissions again. A missing search result is not a reason to create another copy.

## What monitoring clients see

- Only the nodes that the owner selected, by name. Two nodes with the same name get a number. Other nodes appear only as a
  count, and asking for one by name gives the same answer as a name that does not exist.
- Names are cut to 64 characters on one line, and IP and MAC addresses in them are replaced by `(address)`. They are data
  that others may have written, and the tools tell the client so.
- No addresses, check targets, original error messages or disk contents. Process names need a permission of their own.
- Times have the offset of the time zone that the reports use.

Each connection can call these tools 30 times a minute, apart from the limit for the other tools. Wrong arguments and a
missing permission are answered with `result.isError: true` and a sentence that says what to change. Audit entries keep
the connection, tool and time for 30 days.

## What runbook clients see

- Titles and plain text of saved working copies. Code, links and attachments are left out, and unsupported HTML is
  skipped.
- Only runbooks whose linked nodes, including inline mentions, are all in scope. Runbooks without a node are never
  included.
- Only runbooks reviewed when the permissions were applied, unless automatic inclusion is on. Exclusions always win.
- Scope and document identity use persistent identifiers, so reusing a name does not transfer a grant.
- Runbooks over 128 KiB, or over 32,000 characters after conversion, are skipped. So are files that do not match their
  indexed copy.

Dorack checks for known node names and some sensitive patterns, but these checks can miss secrets. AI text is untrusted
input. Dorack never runs commands from it and has no tool that deletes.

The change history keeps proposed text and previous paragraphs in PostgreSQL, also after a connection is revoked. Audit
entries keep the connection, operation and time for 30 days.

## What node clients see and change

- Only the nodes that the owner selected and those that the connection added. Asking for another one gives the same answer
  as a name that does not exist. A new node that may be in use already waits for a person, and the client is not told why.
  It can still conclude that a node with that name or address may exist, also outside its selection.
- IP addresses only if the owner allows them. Checks, maintenance, stored settings and links are neither shown nor changed.
- Every write takes a `request_id` and the advertised `mode`, as for runbooks. The same request again gives the same answer
  and changes nothing twice. The states are `added`, `changed`, `archived`, `waiting_for_approval`,
  `waiting_for_a_person_to_install`, `waiting_for_agent`, `agent_connected`, `rejected`, `undone` and `expired`.
- If one node in a request is wrong or changed since its `version`, nothing of the request happens. With `direct`, the
  nodes that need a person get `waiting_for_approval` and the others are done at once.
- A person always decides about a new address for a Proxmox check, a new name for a Kubernetes check without a namespace,
  and deleting a node that others share or that holds or is linked to a node outside the selection.
- Dorack makes the install command from the options of the owner. Its code is for one node, works once and for 15 minutes,
  and stops working when the permission or the connection does. A code that a person made is never replaced.

Each connection can call these tools 30 times a minute, apart from the other limits. Without approval it can add 100, edit
100 and delete 20 nodes a day. It can have 5 open proposals, which expire after 7 days. The change history keeps what was
proposed and the earlier values in PostgreSQL. Decided entries are deleted after a year.

## Protocol

Dorack supports stateless Streamable HTTP with JSON responses. Clients of MCP `2026-07-28` can call `server/discover`,
`tools/list` and `tools/call` with per-request metadata. Clients of `2025-11-25`, `2025-06-18` or `2025-03-26` start with
`initialize`. The tools are the same.

OAuth supports public clients with dynamic registration, one exact redirect URI, S256 PKCE, `state` and the exact MCP
resource URL. Redirects are limited to the Claude callback or an HTTP loopback callback on a high port. Client secrets,
client metadata URLs, cross-origin browser requests and cookies on the MCP hostname are not supported. A loopback
callback identifies a local process only.

| Response from `/mcp` or `/mcp/runbooks` | What to check |
| --- | --- |
| 200 · `result.isError: true` | The tool could not complete the request. For the monitoring and node tools, the text says why. For the runbook tools, check the permissions, refresh the tool list and review the document and AI change history. This response does not tell whether a document exists. |
| 400 · `-32020` | The version and method headers must match the JSON body. A tool call also needs a matching `Mcp-Name`. Check for duplicate or stripped headers at the proxy. |
| 400 · `-32022` | Select a revision from the supported versions in the response. |
| `-32602` · 400 or legacy 200 | Check tool names and arguments against the latest tool list. Check client capabilities in `params._meta` for 2026 requests. |
| 401 | Sign in or renew the token, or check whether the grant expired, was paused or was revoked. |
| 404 on the management hostname | No token can be used, or Dorack is not set up for HTTPS. |
| 405 | Send a POST. Dorack does not open a standalone GET stream. |
| 415 | Send JSON with `Content-Type: application/json`. |
| 429 | The connection reached its limit of six calls a minute. The monitoring and node tools do not count towards it. |

Keep tokens, headers and request bodies out of logs and support messages.

| Item | Lifetime |
| --- | --- |
| Approval request | 10 minutes |
| Authorization code | 1 minute |
| Access token | At most 5 minutes |
| Refresh token | Rotates on use. Reuse revokes the connection. |
| Grant | Up to 30 days |
| Token that an administrator created | 7, 30 or 90 days |

Emergency stop invalidates all grants, pending requests and API keys. Allowing new connections again leaves the old
grants stopped. One with a token can be allowed again by its owner.

## Optional PC adapter

The [PC adapter](web/public/dorack-pc.mjs) is for apps that launch stdio tools. It supports `get_status_summary` only and
needs Node.js 22 or newer. Set the program to `node` with two separate arguments: the absolute path of the script and the
HTTPS MCP URL.

It opens the local browser for approval on the first tool call. Credentials live in process memory, so a restart requires
a new approval. Closing the process does not revoke the grant.

The downloaded file includes its [Apache 2.0 license](LICENSES/Apache-2.0.txt). The remote MCP server is part of Dorack
under [AGPL-3.0-only](LICENSE). See [source availability for operators and clients](LICENSING.md).
