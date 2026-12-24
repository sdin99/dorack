# Dorack

A self-hosted **homelab control plane**. Edit your infrastructure as a live
topology graph, monitor it per-axis (infra + per-software probes), and keep
node-linked runbooks alongside it — in one open-source dashboard.

**[dorack.dev](https://dorack.dev)** · **[Documentation](https://dorack.dev/docs)** · [AGPL-3.0-only](./LICENSE)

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
  and a software API check at the same time, and choose which one decides the
  status on the map.
- **[Agent](https://dorack.dev/docs/agent/)** — `dorack-agent` reports CPU, memory, disk and GPU use and program
  versions from Linux hosts with systemd and from Windows. On Linux it can also
  list Docker containers. It opens no port and accepts no remote commands.
- **Built-in adapters** — `tcp`, `http`, `k8s` (in-cluster), `proxmox` (PVE API),
  `postgresql` (read-only account), `system` (node_exporter). Adding a source is
  one file plus one register call.
- **[AI servers](https://dorack.dev/docs/ai-servers/)** — status and version of Ollama, vLLM, llama.cpp,
  ComfyUI and seven more from only their address. It runs no model and needs no key. MCP servers can be
  registered too: Dorack checks that they answer and counts their tools.
- **Runbooks** — markdown runbooks linked to nodes, with an in-app editor,
  `[[node:…]]` links, Git sync, attachments and saved versions.
- **[AI connections](https://dorack.dev/docs/ai/)** — remote MCP for status counts and, with separate permission,
  runbook search, reading, proposals and direct saves.
- **[Sign-in](https://dorack.dev/docs/sign-in/)** — optional two-factor authentication with recovery codes, and
  a limit on failed sign-ins.
- **EN / KO** throughout.

## Architecture

- `web/` — Vite + React + TS. React Flow + dagre for the topology canvas.
- `api/` — Hono + drizzle on Postgres. Schemas: `inventory` (nodes/edges),
  `docs` (runbooks), `monitoring` (alerts), `auth` (users/sessions).
- `agent/` — `dorack-agent`, a Go service for Linux and Windows hosts.
- `deploy/` — Kubernetes manifests.
- `site/` — this project's website + docs ([dorack.dev](https://dorack.dev), Astro + Starlight).

## Quickstart

### Docker Compose

You need an x86-64 server with Docker and Docker Compose v2.

```bash
mkdir -m 700 dorack && cd dorack
curl -fsSLO https://github.com/sdin99/dorack/releases/latest/download/compose.yaml
docker compose run --rm init >> .env
docker compose up -d --wait
```

Open <http://localhost:18301> on the server and sign in as `admin`. The password
is `DORACK_ADMIN_PASSWORD` in `.env`. Keep a private copy of that file with your
backups: it holds the encryption keys.

Dorack opens only on that server until you
[set an address or a reverse proxy](https://dorack.dev/docs/compose/#open-from-other-computers).
The guide also covers [Windows](https://dorack.dev/docs/compose/#install-on-windows)
and [backup and updates](https://dorack.dev/docs/backup/).

### Kubernetes

`deploy/base` is a Kustomize base. See
[Kubernetes](https://dorack.dev/docs/kubernetes/) for the steps and
[`deploy/base/README.md`](deploy/base/README.md) for a full overlay.

### From source

See [Developing Dorack](DEVELOPMENT.md).

## First login, and losing it

On a database with no users, the api creates an `admin` account. The password
comes from `DORACK_ADMIN_PASSWORD`, which `init` sets for Docker Compose. Without
it, a password is generated and printed to the log **once**, in whichever pod ran
the bootstrap.

`DORACK_ADMIN_PASSWORD` is read only when there are no users yet — setting it
later does nothing, because the bootstrap returns early once an account exists.

If the password is lost, run a command inside the container. It prints a new
password and ends every session of the user:

```bash
docker compose exec dorack node dist/cli/account.js reset-password
```

`disable-2fa` in place of `reset-password` turns off two-factor
authentication for someone who lost both the phone and the recovery codes. See
[Sign-in](https://dorack.dev/docs/sign-in/).

Every boot logs which branch it took (`admin user already exists — bootstrap
skipped`), so you can tell "never bootstrapped" from "bootstrapped in a pod that
is gone".

## Container image

```
ghcr.io/sdin99/dorack:<version>         # exact version, published by one build
ghcr.io/sdin99/dorack@sha256:...        # what a deployment should pin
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

## License

Dorack's server, web UI and remote MCP implementation use
[GNU AGPL version 3 only](./LICENSE). The standalone
[PC adapter](./web/public/dorack-pc.mjs) uses [Apache 2.0](./LICENSES/Apache-2.0.txt).
Earlier MIT releases keep their original terms.

See [licensing and source distribution](./LICENSING.md) before publishing
an image or operating a modified service. See [brand guidelines](./TRADEMARKS.md)
for the use of the Dorack name and logo.
