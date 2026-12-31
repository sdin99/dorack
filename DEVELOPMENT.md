# Developing Dorack

This page is for changing Dorack. To install it, see the
[Quickstart](https://dorack.dev/docs/).

## Where things are

- [`web/`](web): the web interface, with Vite, React and TypeScript. React Flow
  and dagre draw the map.
- [`api/`](api): the server, with Hono and Drizzle on PostgreSQL. Its schemas are
  `inventory` (nodes and connections), `docs` (runbooks), `monitoring` (alerts) and
  `auth` (users and sessions).
- [`agent/`](agent): `dorack-agent`, a Go service for Linux and Windows.
- [`deploy/`](deploy): the Kubernetes manifests.
- [`site/`](site): [dorack.dev](https://dorack.dev) and its guide, with Astro and Starlight.
- [`readme/`](readme): the translations and the pictures of the README.

## Run the dev servers

You need Node.js 22, pnpm and Docker. Start a database that only this computer
can reach:

```bash
docker run -d --name dorack-pg \
  -e POSTGRES_USER=dorack -e POSTGRES_PASSWORD=dorack -e POSTGRES_DB=dorack \
  -p 127.0.0.1:5432:5432 postgres:17
```

Then start the API and the web UI from the checkout:

```bash
pnpm install

export POSTGRES_HOST=localhost POSTGRES_DB=dorack \
       POSTGRES_USERNAME=dorack POSTGRES_PASSWORD=dorack \
       DORACK_RUNBOOKS_DIR="$PWD/runbooks" \
       DORACK_COOKIE_SECURE=false

pnpm dev   # web: http://localhost:5173, API: port 3001
```

The API creates the tables on start. On a database without users it also creates
`admin`, and prints the password once unless you set `DORACK_ADMIN_PASSWORD`. Once a
user exists, that setting does nothing. [`api/.env.example`](api/.env.example) lists
the settings.

## Run the tests

Most tests are plain scripts in [`scripts/`](scripts) that need no browser. The first
group takes a few seconds:

```sh
pnpm build
node scripts/run-tests.mjs rules
```

The second group takes about a minute and needs an empty PostgreSQL. It creates and drops
databases there, so never give it the server of an installation. The tests only run on a
server called `postgres`:

```sh
echo "127.0.0.1 postgres" | sudo tee -a /etc/hosts
docker run -d --rm --name dorack-tests \
  -e POSTGRES_USER=lab -e POSTGRES_PASSWORD=lab -p 127.0.0.1:5433:5432 postgres:17
POSTGRES_HOST=postgres POSTGRES_PORT=5433 POSTGRES_USERNAME=lab POSTGRES_PASSWORD=lab \
  node scripts/run-tests.mjs database
docker stop dorack-tests
```

A new `scripts/test-….mjs` has to be in one of the lists in
[`scripts/run-tests.mjs`](scripts/run-tests.mjs). The browser tests are in [`e2e/`](e2e).

## Build and run the image

`compose.test.yaml` builds the image from the checkout and runs it with its own
database. Monitoring is off, so sample nodes are never contacted.

```sh
node scripts/init-compose.mjs
docker compose -p dorack-source --env-file "$HOME/.dorack/compose.env" -f compose.test.yaml up -d --build --wait
```

Open <http://127.0.0.1:18301> and sign in as `admin` with
`DORACK_ADMIN_PASSWORD` from `~/.dorack/compose.env`. You can also fill in
[`.env.example`](.env.example) by hand and keep it outside the checkout. If Dorack is already
installed on this computer, change `DORACK_BIND_PORT` first.

People install from [`compose.yaml`](compose.yaml) instead. The release workflow
fills in the image. To try that file with your own build:

```sh
docker build -t dorack:local .
sed 's|${DORACK_IMAGE:?[^}]*}|dorack:local|' compose.yaml > /tmp/compose.yaml
node scripts/test-compose-install.mjs /tmp/compose.yaml
```

The test follows the install, backup and restore steps of the guide in a
separate project, and removes it afterwards.

## Published images

The release workflow publishes two tags for an image: the exact version and
`sha-<commit>`. There is no `latest`, because a restart could then change what is
running. Each tag comes from exactly one build, and
[`scripts/check-release-tags.py`](scripts/check-release-tags.py) checks this in CI.

A tag names two images, one for x86-64 and one for ARM64. Each is built, installed
and scanned on a runner with that processor. They get their tag only after both
have passed.

A tag can still be moved in a registry, so pin the digest in a deployment:

```text
ghcr.io/sdin99/dorack@sha256:...
```

## Dev pod on Kubernetes

`deploy/dev` mounts a checkout from the node through `hostPath` and runs
`pnpm dev` in the pod, so edits on the node take effect immediately. It is not
a way to install Dorack:

- The source must be on the node where the pod runs.
- The security settings check of this repository rejects `hostPath`, and so do
  namespaces with the `restricted` Pod Security Standard.
- It serves Vite on port 5173, in a container named `dev`.

Point the volume at your checkout, then apply the manifests:

```yaml
volumes:
  - name: src
    hostPath:
      path: /home/youruser/projects/dorack
      type: Directory
```

```bash
kubectl apply -f deploy/postgres/
kubectl apply -f deploy/dev/
kubectl port-forward -n dorack svc/dorack 5173:80
```

Commands for this pod need `-c dev`:

```bash
kubectl logs -n dorack deploy/dorack -c dev
kubectl exec -n dorack deploy/dorack -c dev -- sh -lc \
  'export PATH=/workspace/.pnpm-home:$PATH; cd /workspace/api && pnpm db:migrate'
```

The first start installs the dependencies and can take a few minutes.

If `pnpm install` stops with `ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY`, the
checkout has a `node_modules` that was built on the host for a different libc.
The manifest passes `--config.confirmModulesPurge=false` to skip this prompt.
Do not confirm the prompt or pass that option on the host while the pod runs.
Both delete the `node_modules` that the pod is using.

## APIs

- [Management API](MANAGEMENT-API.md): what the web interface calls, with the rules for node types, `meta`, checks,
  archiving and undo.
- [AI connections](AI-CONNECTIONS.md): the MCP and OAuth endpoints, their tools and the proxy requirements.
- [Status summary](scripts/summary-access.md): external access with an API key, and direct HTTPS.

## Health checks

A check is stored as a probe in the `meta` of its node. The `type` of the probe
selects an adapter under `api/src/health/adapters/`: `tcp`, `http`, `k8s`,
`proxmox`, `system` (node_exporter) or `postgresql`. AI programs share the adapter
`program.ts`: their `type` is the id of the program, and `api/src/lib/program-apis.ts`
lists the paths it may ask for. Add only paths that do not run a model.

To add a source, add one file there and register it once. An adapter takes the
probe and returns a status and, optionally, the values it read. It returns
`unknown` when it is not configured, so a new adapter can be released before
anyone sets it up.

### Kubernetes probes

```jsonc
{ "type": "k8s", "namespace": "alpha" }                         // the namespace
{ "type": "k8s", "namespace": "alpha", "service": "gateway" }    // one Service
{ "type": "k8s", "namespace": "alpha", "cronjob": "db-backup" }  // one CronJob
```

The settings window edits the namespace only. The other fields are set through
the API.

- **Namespace**: reports the readiness of pods, Deployments and StatefulSets.
  An empty namespace is `unknown`, because the probe may have been unable to read
  it.
- **Service**: `ok` when it has ready endpoints. A Service with
  `ownerReferences` and no endpoints is `unknown`, because its owner decides how
  many instances exist. For example, a single-instance database has no replica
  behind its read-only Service.
- **CronJob**: grades the result of the last run and never reports a job as late,
  because no fixed limit fits both hourly and weekly jobs. When the Job of the
  last run is gone, `lastSuccessfulTime` at or after `lastScheduleTime` counts as
  `ok`, and anything else is `unknown`.

### Discovery

`"discover": true` on a namespace probe creates a node for each Service and
CronJob in the namespace, with its probe already set. It is off by default and
has no switch in the settings window.

- The id of a node is its cluster coordinate, for example
  `apps/cronjob/nightly-backup`. An existing node with a probe for the same
  object is used instead, whatever its name.
- Deployments have no probe of their own, so they are only counted. Services
  with `ownerReferences` are only listed under their owner.
- Discovery does not delete nodes. When an object disappears, it sets
  `meta.discovered.goneAt` on the node, and clears it when the object returns.
  A kind that could not be read is not marked, because Dorack cannot tell a
  deleted object from one it failed to read.

## Documentation

The site is in [`site/`](site), and [`site/STYLE.md`](site/STYLE.md) describes
how to write for it. Change the English and the Korean page together.

[`e2e/docs-shots.yaml`](e2e/docs-shots.yaml) starts a new installation with a
small example network, follows the Quickstart in both languages, and takes the
pictures of the guide. Run it again when those screens change, on a computer
where nothing else uses the network 192.0.2.0/24:

```sh
docker compose -f e2e/docs-shots.yaml run --build --rm shots
docker compose -f e2e/docs-shots.yaml down -v
```

## README

The README is in English, and [`readme/`](readme) has its translations. Change all
of them together. `scripts/check-docs-translations.py` reports a translation that
is older than the English text. If a change in English needs none in a
translation, record that you checked it with a comment on its last line:
`<!-- sourceCommit: … -->`.

[`e2e/readme-shots.yaml`](e2e/readme-shots.yaml) takes the pictures, in the same
way as those of the guide:

```sh
docker compose -f e2e/readme-shots.yaml run --build --rm shots
docker compose -f e2e/readme-shots.yaml down -v
```
