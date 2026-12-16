---
title: API keys
description: Calling the sorack api from a script with a bearer key.
---

Everything the web UI does goes through `/api/*`. Scripts can call the same
API with an API key. Use a key for sync jobs, reconcilers, and other tools that
run without a person at a browser.

## Issue a key

Go to **Settings → API keys** and select **New key**. Choose a scope, give the
key a name you will recognize later, and copy the value. sorack stores only
`sha256(key + AUTH_SECRET)`, so the value cannot be shown again.

You can create keys only from a signed-in session. A key cannot create or
revoke other keys.

## Send it

```bash
curl -H "Authorization: Bearer $SORACK_API_KEY" \
     https://sorack.example.com/api/inventory
```

## Scopes

| Scope | Allows |
|---|---|
| `read` | `GET`, `HEAD`, `OPTIONS` |
| `write` | Every API operation |

Scopes are checked by HTTP method, not by a list of routes, so new routes are
covered automatically.

`POST /api/nodes/:id/probe/test` requires `write` even though it does not change
stored data, because it opens a connection to an address supplied by the
caller.

## Telling the two failures apart

```
401  {"error":"unauthorized"}
403  {"error":"this API key is read-only","scope":"read"}
```

`401` means the key is missing, malformed, or revoked, or that
`SORACK_AUTH_SECRET` has changed since the key was created (see
[Configuration](/docs/configuration/#auth)); create a new key. `403`
means the key is valid but its scope does not allow the request; change the
scope or use a different key. Do not retry on `403`: the result will not
change.

## Checking that requests arrive at all

Each successful request updates the key's **last used** time, shown next to
the key in Settings. If a key you just set up still shows *never used*, your
requests are not reaching sorack. A common cause is an identity proxy in front
of sorack that returns its login page with status `200`, which most clients
treat as success.

## Attaching software to a node

Software that runs on a host or VM is not a separate node. It is stored on the
node it runs on, in `meta.software` (the list of software ids) and
`meta.softwareProbes` (the probe for each one). Set both with a `PATCH` to the
node:

```bash
curl -X PATCH .../api/nodes/k8s-master -H 'content-type: application/json' -d '{
  "meta": {
    "software": ["containerd", "kubelet", "cnpg"],
    "softwareProbes": { "cnpg": { "type": "tcp", "host": "10.0.0.10", "port": 5432 } }
  }
}'
```

`PATCH` merges `meta`, so keys you do not send are kept. Two exceptions matter
for scripts:

- `meta.software` is an array and is replaced as a whole.
- When you send `meta.software`, sorack deletes the probes of any software not
  in the new list. This matches the UI, where unchecking software also removes
  its probe and collected metrics.

Because of this, one `PATCH` per software item does not add up. For example,
sending `{"software":["containerd"],…}` and then `{"software":["kubelet"],…}`
leaves only `kubelet`, with no error. Send the complete list for a node in a
single `PATCH`.

You do not need to send `meta.observed.*`. The collector owns it, and sorack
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
The default follows `SORACK_HEALTH_FRESHNESS_MULTIPLIER` on the server.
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

Subscribe to server-sent events at `GET /api/events`. The server sends
`health.changed` after saving a check transition or incident and
`inventory.changed` after saving a node edit. Refresh inventory and alerts
on either event and on `connected` after reconnecting. Refresh inventory
periodically to catch expired results.

## PostgreSQL runtime checks

TCP checks only test port availability. To query a running database, supply the
following JSON array in the API server's `SORACK_PG_TARGETS` environment variable
and restart the API server. This checks registered databases only. It does not scan installed packages.

```json
[{"nodeId":"worker-02","host":"db.example.com","port":5432,"database":"app","username":"db_observer","password":"REPLACE_ME"}]
```

- Use a dedicated read-only login with permission to connect to the target database.
  The check does not read application tables. Keep credentials in a secret store or a
  protected environment file outside the repository. In a Compose environment file,
  single-quote the entire JSON value.
- Register one target per node ID. Duplicate IDs or invalid entries disable the entire list.
  Certificate verification is on by default. Reserve `"tls":false` for isolated local tests.
- Under **Software settings → PostgreSQL → Connection**, select **PostgreSQL** and
  run **Check now**. The preview leaves your manual version unchanged until you apply and save it.
- Scheduled collection requires both `SORACK_HEALTH_ENABLED=true` and monitoring
  for the software. The server setting affects other monitored nodes too and defaults
  to off in the test stack.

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

Enable **Automatic collection** in **Basic info** and save to monitor the registered
PostgreSQL target. Manual entries and hidden fields are preserved. Switching from
TCP changes the check target and clears its previous history. With collection off,
enter values directly. With it on, select a reading to override it or use **Restore auto**.

**Advanced settings** lets you choose individual display modes. Changing display
modes alone does not change the target or polling interval.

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
   PostgreSQL targets must be removed first. A stale archive entry returns `409`.

### Concurrent edits and retries

Read `uid` and `editVersion` from the node or inventory response. For
`PATCH` and `DELETE /api/nodes/:id`, send both in the quoted `If-Match`
header, for example `If-Match: "uid:editVersion"` with the actual values.
A different UUID or editable state returns `412`. Refresh and review the change
before submitting again. Probe readings, status and timestamps do not change
this version. Sending only the quoted UUID checks identity alone.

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

- Keys do not expire. To stop using one, revoke it. Check its **last used**
  time before you revoke it.
- Validation errors return `400` and name the field. Conflicts return `409`,
  including duplicate node IDs or duplicate `(source, target, type)` combinations.
- Keys created before this feature was renamed from "API tokens" start with
  `sorack_pat_`. New keys start with `sorack_key_`. Both are accepted.
