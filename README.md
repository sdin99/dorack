# sorack

A self-hosted **homelab control plane**. Edit your infrastructure as a live
topology graph, monitor it per-axis (infra + per-software probes), and keep
node-linked runbooks alongside it — in one open-source dashboard.

**[sorack.com](https://sorack.com)** · **[Documentation](https://sorack.com/docs)** · [AGPL-3.0-only](./LICENSE)

> **Status:** early release. The data model and UI are stable enough to use;
> expect rough edges around onboarding, packaging and adapter breadth.

## Features

- **Inventory + topology** — create, rename, reparent and connect nodes with
  typed edges directly on the graph. Layout is auto-managed (dagre), so cosmetic
  edits don't reshuffle the picture.
- **Two-axis node model** — every node has an _infra_ type (host, vm, container,
  k8s_namespace, router, …) and zero or more _software_ attachments (Proxmox VE,
  PostgreSQL, Jellyfin, …). Detail fields and monitoring slots merge from both.
- **Per-axis monitoring** — one probe per axis. Run an infra reachability check
  and a software API check at the same time; the StatusLine picks a primary
  aspect and offers a pill row to switch.
- **Built-in adapters** — `tcp`, `http`, `k8s` (in-cluster), `proxmox` (PVE API),
  `system` (node_exporter). Adding a source is one file plus one register call.
- **Runbooks** — markdown runbooks linked to nodes, with an in-app editor,
  `[[node:…]]` links, Git sync, attachments, confirmed versions and a
  [private sharing preview](AI-CONNECTIONS.md#preview-a-runbook-privately).
- **[AI connections](AI-CONNECTIONS.md)** — remote MCP for status counts and separately authorized runbook search, reading, proposals and direct saves. The optional local stdio adapter supports status counts.
- **EN / KO** throughout.

## Architecture

- `web/` — Vite + React + TS. React Flow + dagre for the topology canvas.
- `api/` — Hono + drizzle on Postgres. Schemas: `inventory` (nodes/edges),
  `docs` (runbooks), `monitoring` (alerts), `auth` (users/sessions).
- `deploy/` — Kubernetes manifests.
- `site/` — this project's website + docs ([sorack.com](https://sorack.com), Astro + Starlight).

## Quickstart

### Docker Compose on one computer

Use Docker Compose v2 and Node.js 22 or newer. From a fresh checkout of this
revision, run the following in Bash or PowerShell.

```sh
node scripts/init-compose.mjs
docker compose -p dorack --env-file "$HOME/.dorack/compose.env" -f compose.test.yaml up -d --build --wait
```

Open [Dorack](http://127.0.0.1:18301) and sign in as `admin`. Read
`SORACK_ADMIN_PASSWORD` in `~/.dorack/compose.env` privately. Change
`SORACK_BIND_PORT` before startup if that port is busy. The app binds to
loopback and starts with health checks against inventory and external reads off.

The first command generates separate database, session, Git and admin secrets.
It refuses to overwrite an existing file. Keep a private backup alongside
your database and runbooks. On Windows, restrict the folder to your account.
To restart, repeat only the Compose command. Keep the same project name and
file. Existing installations should reuse their original credentials, project
name and volumes. Changing the initial password in the file does not reset
an existing administrator.

For an optional HTTPS setup, see [Connect AI with Compose](AI-CONNECTIONS.md#connect-ai-with-compose).
You can also use the [manual settings template](.env.example) without Node.js.
Keep the filled copy outside the checkout and provide all three required secrets.

### Kubernetes

```bash
git clone https://github.com/sdin99/sorack && cd sorack
kubectl create namespace sorack

# Create sorack-db and sorack-app from examples/ with your own secrets.
# Generate SORACK_AUTH_SECRET once per installation and keep it across restarts.
kubectl apply -f deploy/postgres/

# deploy/base is a Kustomize base — write an overlay that supplies your
# namespace, image digest and storage class. With the database above use
# POSTGRES_HOST=sorack-postgres.sorack.svc.cluster.local and POSTGRES_DB=sorack.
# Template and rationale:
#   deploy/base/README.md
kubectl apply -k path/to/your/overlay

kubectl -n sorack port-forward svc/sorack 8080:80
# open http://localhost:8080
```

> `deploy/dev` is **not** this. It mounts a checkout from the cluster node over
> `hostPath` to give you live reload while working on sorack — it needs the
> source on the node, and `hostPath` is rejected by this project's own
> hardening check. See [Developing on sorack](https://sorack.com/docs/kubernetes/).

Migrations run automatically on api boot. The full self-hosting guide —
Secrets, adapters, environment reference and troubleshooting — is at
**[sorack.com/docs](https://sorack.com/docs)**.

## First login, and losing it

On a database with no users, the api creates an `admin` account. The password
comes from `SORACK_ADMIN_PASSWORD`, or is generated and printed to the log
**once**, in whichever pod ran the bootstrap.

Set `SORACK_ADMIN_PASSWORD` if you would rather not depend on that. It is read
only when there are no users yet — setting it later does nothing, because the
bootstrap returns early once an account exists.

**There is no reset flow.** If the generated password is gone and no session
survives, recover it directly against the database:

```sql
-- prints the hash format the api expects; generate a new one the same way
-- the app does (scrypt), or simply delete the user and let the next boot
-- bootstrap a fresh admin:
DELETE FROM auth.users WHERE username = 'admin';
```

Then restart the api and read the new password from its log. Every boot logs
which branch it took (`admin user already exists — bootstrap skipped`), so you
can tell "never bootstrapped" from "bootstrapped in a pod that is gone".

## Container image

```
ghcr.io/sdin99/sorack:0.1.7             # exact version, published by one build
ghcr.io/sdin99/sorack@sha256:...        # what a deployment should pin
```

Only immutable references are published: an exact version and a `sha-<commit>`
tag. There is deliberately no `latest` — pinning a mutable tag means a restart
can silently change what you are running.

That property comes from the release workflow publishing each tag from exactly
one build, and it is enforced by `scripts/check-release-tags.py` in CI because
it was once untrue: a release pushes both `main` and the version tag, each
triggered a build, and for a while both claimed `sha-<commit>`. The tag moved
between two digests a minute apart and the displaced one was left untagged.
A registry tag is a pointer either way — **pin the digest** and the question
does not arise.

> A `latest` tag exists from the first release and points at `0.1.1` forever.
> It will not be updated. Do not use it.

## License

Dorack's server, web UI and remote MCP implementation use
[GNU AGPL version 3 only](./LICENSE). The standalone
[PC adapter](./web/public/dorack-pc.mjs) uses [Apache 2.0](./LICENSES/Apache-2.0.txt).
Earlier MIT releases keep their original terms.

See [licensing and source distribution](./LICENSING.md) before publishing
an image or operating a modified service. See [brand guidelines](./TRADEMARKS.md)
for the use of the Dorack name and logo.
