# Developing Dorack

This page is for changing Dorack. To install it, see the
[Quickstart](https://dorack.dev/docs/).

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

The API creates the tables on start. It prints the admin password once, unless
you set `DORACK_ADMIN_PASSWORD`. [`api/.env.example`](api/.env.example) lists
the settings.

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

## Documentation

The site is in [`site/`](site), and [`site/STYLE.md`](site/STYLE.md) describes
how to write for it. Change the English and the Korean page together.

[`e2e/docs-shots.mjs`](e2e/docs-shots.mjs) follows steps 3 to 5 of the
Quickstart in both languages and takes its pictures. Run it again when those
screens change.
