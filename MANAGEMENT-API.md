# Management API

The web interface reads and changes Dorack through `/api`. This page describes the parts that are not obvious from the
code in [`api/src/routes`](api/src/routes).

Only a signed-in browser can call this API. There is no key for it, and it can change with any release. Scripts and
other services use the [status summary](https://dorack.dev/docs/api/), and AI apps use
[AI connections](https://dorack.dev/docs/ai/).

## Node types

`type` must be one of the values below. The API rejects any other value with a
400 error whose message lists the accepted types.

| `type` | Use for | Default probe |
| --- | --- | --- |
| `host` | A physical or bare-metal machine. | `system` |
| `vm` | A virtual machine on a hypervisor. | `system` |
| `container` | An OS-level container, such as LXC. | `system` |
| `router` | The gateway between your LAN and the internet. | `tcp` |
| `k8s_cluster` | A Kubernetes cluster. | `k8s` |
| `k8s_namespace` | A namespace that groups workloads. | `k8s` |
| `k8s_service` | A Service that exposes pods. | `k8s` |
| `k8s_pvc` | A PersistentVolumeClaim. | `k8s` |
| `k8s_cronjob` | A scheduled batch job. | `k8s` |
| `k8s_database` | A database that a Kubernetes operator runs as one cluster. | `k8s` |
| `external_service` | A service you depend on but do not run. | `http` |
| `hosted_app` | An app you deploy and maintain that runs on another provider's platform. | `http` |
| `share` | A network file share (NFS, SMB). | `tcp` |

For `host`, `vm` and `container`, the settings window offers the agent first.

Dorack also accepts four short forms: `ct` (`container`), `ns`
(`k8s_namespace`), `pvc` (`k8s_pvc`), and `svc` (`k8s_service`). They are not
separate types. The detail panel and the type picker treat them as the full
type.

## Node `meta`

`meta` is a free-form object. Its keys fall into three groups, depending on who
writes them. Each group should have only one writer.

| Group | Written by | Example keys |
| --- | --- | --- |
| Your fields | You, in the UI or through the API | `role`, `ip`, `provider`, `software` |
| Observations | The collector, on every check | Everything under `observed.*` |
| Sync annotations | A tool that syncs an inventory into Dorack | `syncedBy`, `probeSkipped`, `adr` |

Two rules apply to both `POST` and `PATCH`:

- A `null` value deletes the key. Dorack does not store `null`.
- `observed` is ignored. Only the collector writes observations.

`PATCH` merges `meta` instead of replacing it, so send only the keys you want
to change. How deep the merge goes depends on the key:

| Key | On `PATCH` |
| --- | --- |
| `manual`, `softwareProbes` | Merged one level deeper. Other entries are kept. |
| `observed` | Ignored. The stored value is kept. |
| Any other key | Replaced as a whole. |

For example, `{"meta":{"manual":{"ip":"192.0.2.10"}}}` changes `ip` and keeps the
other manual fields. `{"meta":{"adr":[…]}}` replaces the whole array.

`POST` and `PATCH` both return the node with the stored fields and a
`monitored` boolean that Dorack computes.

### Keys for a sync tool

These three keys let a tool that manages nodes from another source of truth
explain itself in the UI. All three are optional. They are ordinary `meta`
keys, so you can also set them by hand.

**`syncedBy`** is a string that names the tool that wrote the node.

```jsonc
{ "meta": { "syncedBy": "inventory-sync" } }
```

The detail panel shows *from inventory-sync* next to the values the tool wrote.
The tooltip says that edits made there may be replaced on the tool's next run.
The fields remain editable.

**`probeSkipped`** is a string that explains why a node has no probe.

```jsonc
{ "meta": { "probeSkipped": "behind an identity proxy; 200 means the proxy" } }
```

A node can be [**not monitored**](https://dorack.dev/docs/monitoring/#statuses)
because nobody has set up a probe yet, or because a probe would give a wrong
answer. `probeSkipped` records the second case. It appears next to the
*not monitored* label and nowhere else, so a monitored node never shows it.

**`adr`** is an array of decision records that explain why the node exists.

```jsonc
{
  "meta": {
    "adr": [
      { "id": "ADR-014", "title": "One namespace per app", "url": "https://…" }
    ]
  }
}
```

`id` is required. If `title` is missing, the `id` is shown instead. `url` is
shown as a link only if it starts with `http://` or `https://`.

Dorack stores links only, not the reasoning itself. Keep the decision record in
the repository where it is written and reviewed.

If the array is empty, the detail panel does not show the "Related decisions"
section.

Dorack stores keys it does not recognize and returns them unchanged, so you can
keep your own data in `meta`. A misspelled key is not an error, so check the
detail panel after your first write.

## Attaching software to a node

Software that runs on a host or VM is not a separate node. It is stored on the
node it runs on, in `meta.software` (the list of software ids) and
`meta.softwareProbes` (the probe for each one). Set both with a `PATCH` to the
node:

```json
{
  "meta": {
    "software": ["containerd", "kubelet", "cnpg"],
    "softwareProbes": { "cnpg": { "type": "tcp", "host": "192.0.2.10", "port": 5432 } }
  }
}
```

`PATCH` merges `meta`, so keys you do not send are kept. Two exceptions apply.

- `meta.software` is an array and is replaced as a whole.
- When you send `meta.software`, Dorack deletes the probes of any software not
  in the new list. This matches the UI, where unchecking software also removes
  its probe and collected metrics.

Because of this, one `PATCH` per software item does not add up. For example,
sending `{"software":["containerd"],…}` and then `{"software":["kubelet"],…}`
leaves only `kubelet`, with no error. Send the complete list for a node in a
single `PATCH`.

You do not need to send `meta.observed.*`. The collector owns it, and Dorack
keeps the stored value on every write.

## Current health and result validity

Use `currentHealth.status` in `GET /api/inventory` and node responses for current
health. The legacy `status` field holds the stored state. `currentHealth.primary`
identifies the selected check. If the selection is unavailable, infrastructure
comes first, followed by software in registration order. Each entry in `checks`
includes its status, reason, effective interval (`periodMs`) and validity
(`validForMs`). `extraFailures` lists failed checks other than the primary.

Maintenance (`maintenance`) takes priority, followed by no configured checks
(`unmonitored`). Disabled collection, a pending check, an invalid timestamp or
an expired reading give `unknown`. The respective `reason` values are `disabled`,
`pending`, `invalidTime` and `stale`. A current reading (`result`) can report
`ok`, `warn`, `err` or `unknown`.

Set **Result validity** under monitoring to 2 through 10 effective intervals.
The default follows `DORACK_HEALTH_FRESHNESS_MULTIPLIER` on the server.
At the default of 2, a 30-second check stays current through 60 seconds after
completion. Software intervals between collector sweeps round up to the next
eligible sweep.

To override the default via the API, add an integer such as
`"freshnessMultiplier": 3` to the existing check in `meta.probe` or
`meta.softwareProbes`. To inherit again, send the complete check without this
field. Changing validity preserves the schedule and consecutive failure count.

## Check incidents and notifications

`GET /api/alerts` returns the full history. Add `?view=bell` to get every open
incident, legacy alerts and up to 100 recent history entries. Legacy alerts
have a null `eventKind`.

Each check has a `nodeUid` and a `checkKey` (`infra` or the software ID).
A current failure creates one `opened` event. The next healthy result for
that check sets `closedAt` on the opening event and adds a `recovered` event
with the same `incidentId`. Removing the check, changing its target or
permanently deleting the node closes the incident with an `ended` event.

Count an opening as active only while `closedAt` is null and
`currentHealth.checks[checkKey].status` is `err`. Maintenance, archival,
disabled collection, warnings and expired readings leave resolution pending.
Changing the primary check preserves open incidents.

The app shows failures that share a cause as one alert. The API returns each
check on its own.

Subscribe to server-sent events at `GET /api/events`. The server sends
`health.changed` after saving a check transition or incident and
`inventory.changed` after saving a node edit. Refresh inventory and alerts
on either event and on `connected` after reconnecting. Refresh inventory
periodically to catch expired results.

Manage the channels that messages go to under `/api/notifications`. `POST` creates a channel and `PATCH /:id` changes one.
Both take `kind` (`discord`, `telegram`, `slack`, `teams`, `ntfy`, `mail` or `webhook`), `name`, `tags` (a list, or
null for every node) and `lang` (`ko` or `en`). `gets` lists what the channel receives: `alerts` (failures and
recoveries), `jobs` (scheduled jobs that fail or are not completed in time), `disk` (disks that are low on
space or have room again) and, for mail only, `week` and `month` (reports). A
channel created without it receives `alerts`. Discord, Slack and Microsoft Teams also need `address` (the
webhook URL, for Teams the one of a workflow). Telegram needs `token` (the bot token) and `chat` (an object with
the numeric `id` of the chat). ntfy needs `server` (its address
without a path) and `topic`, and takes an access token as `token`. A webhook
needs `address` and takes one `header` (an object with `name` and `value`).
Leave these out of a `PATCH` to keep the saved ones. For ntfy and webhooks,
null removes the token or the header, and both have to be sent again when the
address leads to another server (`again`). No response contains an address,
a token or the value of a header. When messages do not arrive, `failing` gives
the reason and the time of the first failure. The reason `unsupported` means that
a newer version created the channel. This version can only delete it.
`POST /test` sends a test message to a place given in the same fields, or to a
saved channel by its `id`. `PATCH /settings` with `baseUrl` sets the address
that messages link to. The JSON that a webhook receives is described in the
[guide](https://dorack.dev/docs/notifications/#json-format).

`POST /pulse` with an `address` makes Dorack send a signal there every minute, for a service that notices when
Dorack stops. It sends one signal first and saves the address only if that arrives. `DELETE /pulse` stops it. `GET`
returns only the `host`, when the last signal arrived (`sentAt`) and since when and why it does not (`failing`).
`PATCH /settings` with `versionCheck` switches the daily look for a newer version on or off. `GET` returns the
result as `version`: `own`, null for an image without a version, and `newer`, null if there is none.

Mail needs `to` (a list of up to 10 addresses) and `zone` (the time zone of the
times in it, such as `Asia/Seoul`). Every mail channel sends from one `account`:
`address`, `host`, `port`, `security` (`starttls`, `tls` or `none`), `user`
(the address if left out) and `password`. Send it with the first mail channel, and
later only to change it for all of them. Leave `password` out to keep the saved
one, which has to be sent again when the server, the port, the security or the
user changes (`again`), or pass null for a server without a sign-in. An account that
sends through Microsoft 365 has `address`, `tenant`, `client`, `clientSecret` and
`expires` instead, the last day of the secret, such as `2027-06-23`. Its secret can
be left out as long as the tenant and the client stay the same (`againApp`).
`GET` returns the account as `mail`, without the password or the secret. Deleting
the last mail channel deletes the account. If a mail server takes only some of the
addresses, `/test` lists the others in `refused`.

For Telegram, `POST /telegram/bot` with a `token` returns the `username` of the
bot. `POST /telegram/chat` with a `token` and a `chat` (an ID or a public
`@name`) returns the `chat` to save.

## PostgreSQL checks

For a preview, send this body to `POST /api/nodes/worker-02/probe/test`.
For monitoring, set `meta.softwareProbes.postgresql` to the same object. Omit credentials.

```json
{"type":"postgresql","host":"db.example.com","port":5432,"database":"app"}
```

The collector stores version, database size, current connections (which may include
the checking session), recovery state and last successful check time under
`meta.observed.software.postgresql`. Check `health.status` and `pgCheckedAt`
together because failed checks preserve the last successful values. Changing
targets or disabling monitoring clears that history.

### Field display modes

- **Auto** follows the latest successful reading. Recurring updates require a PostgreSQL connection and monitoring.
- **Manual** shows your entry. When the reading differs, you can copy it once and save.
- **Unset** hides the field. Switching to Auto or Unset preserves previous manual entries.

Modes are stored in `meta.softwareSettings.postgresql.fieldModes`. An omitted mode
defaults to Manual for an existing entry, Auto for a configured PostgreSQL connection,
and Unset otherwise. When updating the profile through the API, include its existing
memo, links and other settings to retain them.

```json
{"pgVersion":"auto","pgDatabase":"manual","dbSize":"auto","connections":"unset"}
```

## AI program checks

A program that reports on itself has a check named after it: `ollama`, `magnitude`,
`strata`, `vllm`, `llamacpp`, `litellm`, `openwebui`, `comfyui`, `qdrant`, `langfuse`
or `n8n`. Set it as the check of the same software. It takes only an address, without
a path to ask for, a query or credentials.

```json
{ "meta": { "softwareProbes": { "ollama": { "type": "ollama", "url": "http://192.0.2.30:11434", "failureThreshold": 3 } } } }
```

The collector stores the version as `meta.observed.software.ollama.ollamaVersion` and,
for Ollama, the models in memory as `loadedModels` (`name`, `size` in bytes, `gpu` in
percent). A failed check keeps the version and removes the models. Without
`failureThreshold`, one failure is an error. The web app suggests 3.

## MCP servers

An MCP server is registered like a program somebody typed in: its id is `custom-` and 32
hexadecimal digits of your choice, and `mcp` beside its name says what it is. One node can
have several.

```json
{ "meta": {
  "software": ["custom-0123456789abcdef0123456789abcdef"],
  "softwareSettings": { "custom-0123456789abcdef0123456789abcdef": { "custom": {
    "name": "Docs", "version": "", "icon": "plug", "mcp": { "transport": "http", "made": "Python · FastMCP" } } } },
  "softwareProbes": { "custom-0123456789abcdef0123456789abcdef": { "type": "mcp", "url": "https://mcp.example.com/mcp" } }
} }
```

`transport` is `http`, `sse` or `stdio`. With `stdio` there is no address and no check.
`made`, `repo`, `client` (the AI program that starts it) and `tools` are optional. Set `tools`
only where the check cannot count them.

The `mcp` check takes the full address with its path, without a query or credentials. It can
also be the own check (`meta.probe`) of a node, such as an external service. The collector stores
`transport`, `spec`, `version` and `tools` as `mcp` in `meta.observed.software.<id>`, or in
`meta.observed` for a node's own check. A server that wants a login counts as up and only has
`auth: true` there. A failed check keeps the last values.

## Node identity and archive

Use the server-assigned UUID (`uid`) to follow a node across ID changes.
Both `uid` and `archivedAt` are read-only. Changing only `name` keeps the ID.
`PATCH /api/nodes/:id` with a new `id` moves the existing node and its
relationships together. A runbook referencing either ID, an automatically
discovered node or a server-managed PostgreSQL target can prevent this change.

All removals go through the archive. Archived nodes keep their IDs, leave the
active inventory and stop being monitored. There is no automatic purge.

1. Send `{"ids":["worker-02"]}` to `POST /api/nodes/archive/preview`.
   Review the children, links and runbooks. Send the same IDs and the returned
   `token` to `POST /api/nodes/archive/apply`. For children, set `children`
   to `parent` (nearest surviving ancestor) or `root`. Removing links and
   their software assignments requires `detach: true`. Review again on `409`.
   For a node without children or links, `DELETE /api/nodes/:id` also archives it.
2. Get `id`, `uid` and `archivedAt` from `GET /api/nodes/archive/list`.
   Send these three fields to `POST /api/nodes/archive/restore` to restore the
   same node at the top level. Detached links and moved children stay as they are.
3. For permanent removal, send the same three fields to
   `POST /api/nodes/archive/purge`. Runbook references and server-managed
   PostgreSQL targets must be removed first. `references` in the list has the
   ID of each runbook. `listed` means its document info, `mentioned` its text.
   A stale archive entry returns `409`.

### Concurrent edits and retries

Read `uid` and `editVersion` from the node or inventory response. For
`PATCH` and `DELETE /api/nodes/:id`, send both in the quoted `If-Match`
header, for example `If-Match: "uid:editVersion"` with the actual values.
A different UUID or editable state returns `412`. Refresh and review the change
before submitting again. Probe readings, status and timestamps do not change
this version. Sending only the quoted UUID checks identity alone.

Runbooks work the same way. Read `revision` from the runbook and send it as
`If-Match: "revision"` with `PATCH /api/runbooks/:id`. If the content has
changed since then, the request returns `412` and saves nothing. Without the
header, the fields you send replace the current ones.

Use `POST /api/nodes/batch` for a single transaction. Send an `items` array
with a unique `id`, its `uid`, `editVersion` and a `patch` for each node.
The supported fields are `tags`, `parentId`, `position`, `meta.orderIdx`
and `meta.manual`. A stale item or a cycle cancels the whole batch.

For node creation, update, batch, deletion and archive changes, send a fresh
UUID in `Idempotency-Key` for each action. Reuse it only for an identical
retry within 24 hours, including the original precondition. The response may
include newer probe readings. A conflicting request or a changed node result
returns `409`. Archive retries acknowledge the original action. Check the
archive list for the current state.

## Software connections

Both endpoints must exist and differ. A partial edge update is checked against
the resulting source, target and type. A duplicate returns `409` with the existing
edge ID.

Use `meta.softwareSettings.postgresql.edgeIds` to select incoming edges for
PostgreSQL. Other software profiles use the same field. Send the lowercase UUIDs
returned by the API. Containment edges cannot be selected.

Deleting an edge, changing either endpoint or switching to `contains` removes
its ID from software profiles in the same transaction. Changing only a label
or switching between other relationship types keeps the selection. If a stale
editor sends an invalid reference, the server returns `400`. Reload the inventory
and check your selection before saving again.

Open an edge on the map or select it in a node’s **Connections** tab. If the
same direction and relationship already exist, choose **Open existing**.
In **Target software**, select any number of programs registered on the target.
Clearing all selections keeps the node connection.

Reversing direction or changing the other node resets the selection. Select
programs for the new connection and review the assignments being removed.
**Done** updates the draft. Saving commits the edge and its assignments together
and leaves installations and health checks intact.

## Undoing topology changes

In the map, adding or duplicating a node and reordering its siblings is one
action. Undo archives the new node and puts the siblings back in order. Redo
restores the same UUID under the original parent. A restore from the archive
list still places the node at the top level.

Creating, deleting, retyping, reversing or retargeting a connection uses one
history entry including any software assignments saved with it. Undoing a deletion restores the same connection ID and its
position in each software profile's connection list. Other settings stay intact.
The map keeps up to 100 actions in the current tab. Reloading, signing out or
using the archive explicitly clears that history.

The web client sends these actions to `POST /api/topology/changes`. Each action
uses a fresh UUID in `Idempotency-Key`. An identical retry uses the same key.
The tab keeps the original `plan` and sends it with the last successful key in
`prior` to reverse an action. Each reversal has its own new key. The server
checks the previous receipt, endpoint UUIDs and affected order or software
assignments. The receipt is valid for one reversal within 24 hours. A conflict
or expired receipt returns `409` without changing the topology.

For connection edits, `plan.next` supplies both resulting endpoint IDs and UUIDs.
Each selected program in `next.software` carries its pre-edit `edgeIds` list,
`null` for an existing profile with no list or `false` for an absent profile.
The server checks those snapshots and the old memberships (`bindings`) before
adding or removing only the affected edge ID.

## Restoring node types and software settings

Hover over or press and hold Undo or Redo on the map to see the affected items.
For type changes, software registration, removal and settings edits, the web
client sends the node UUID and edit version in `If-Match` with
`PATCH /api/nodes/:id`. If another edit conflicts or an assigned connection
is missing, the change fails and the history entry stays in place.

Undo restores notes, connection assignments, field input modes and endpoints
removed by a type change or software removal. Checks stay off and collected
readings are not restored. Saves that explicitly change monitoring or include
settings that cannot be safely kept in history are excluded from undo.

## Notes for callers

- Validation errors return `400` and name the field. Conflicts return `409`,
  including duplicate node IDs or duplicate `(source, target, type)` combinations.
