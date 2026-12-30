---
title: Backup and updates
description: Back up and restore Dorack, update to a new version, and go back.
---

Run the commands on this page in the folder that contains `compose.yaml`. On
Kubernetes, use [the commands below](#kubernetes).

## Back up

```bash
docker compose exec -T postgres pg_dump -U dorack -Fc dorack > dorack.dump
docker compose exec -T dorack tar -C /runbooks -cf - . > runbooks.tar
```

You do not need to stop Dorack. Do not edit runbooks during the backup, so that
both files match.

Keep these files together on another server or storage device:

| File | Contents |
| --- | --- |
| `dorack.dump` | Nodes, connections, monitoring settings and history, accounts, and saved versions of runbooks. |
| `runbooks.tar` | Runbooks and their attachments. |
| `.env` | Passwords, encryption keys, and settings. |
| `compose.yaml`, `compose.override.yaml` | The installed version and your container setup. |

Without `.env`, you cannot use stored Git tokens, API keys, or two-factor
authentication again. Keep a backup that contains it where nobody else can read
it.

## Restore

:::danger
This deletes all current data and replaces it with the data in the backup.
:::

On a new server, install Docker, put all files of the backup in one folder, and
run the same commands.

```bash
docker compose up -d --wait postgres
docker compose stop dorack

docker compose exec -T postgres dropdb -U dorack --force dorack
docker compose exec -T postgres createdb -U dorack dorack
docker compose exec -T postgres pg_restore -U dorack -d dorack < dorack.dump

docker compose run --rm -T --no-deps dorack \
  sh -c 'find /runbooks -mindepth 1 -delete; tar -C /runbooks -xf -' < runbooks.tar

docker compose up -d --wait
```

Your password and two-factor authentication also return to their state at the
time of the backup. If the address of Dorack changed,
[connect the agents again](/docs/agent/#install-the-agent).

## Update

To see at the bell when there is a new version, turn on [New versions](/docs/notifications/#new-versions).

1. [Back up](#back-up) first.
2. Read what changed on the
   [releases page](https://github.com/sdin99/dorack/releases).
3. Download the new `compose.yaml` and apply it:

```bash
curl -fsSLO https://github.com/sdin99/dorack/releases/latest/download/compose.yaml
docker compose up -d --wait
```

Your `.env` and data stay in place. Dorack updates the database when it starts.
Agents are [updated separately](/docs/agent/#update-or-remove-the-agent).

## Go back to the previous version

The new version may have changed the database, so go back with the version and
the data together. Put back the `compose.yaml` from the backup you made before
the update, and run the [restore](#restore) commands. Changes made after that
backup are lost.

## Kubernetes

To back up:

```bash
kubectl exec -n dorack statefulset/dorack-postgres -- pg_dump -U dorack -Fc dorack > dorack.dump
kubectl exec -n dorack deploy/dorack -- tar -C /runbooks -cf - . > runbooks.tar
kubectl get secret -n dorack dorack-db dorack-app -o yaml > dorack-secrets.yaml
```

To restore. On a new cluster, first [install Dorack](/docs/kubernetes/) with the
Secrets from the backup.

```bash
kubectl exec -i -n dorack deploy/dorack -- \
  sh -c 'find /runbooks -mindepth 1 -delete; tar -C /runbooks -xf -' < runbooks.tar

kubectl scale -n dorack deploy/dorack --replicas=0
kubectl wait -n dorack --for=delete pod -l app=dorack --timeout=60s

kubectl exec -n dorack statefulset/dorack-postgres -- dropdb -U dorack --force dorack
kubectl exec -n dorack statefulset/dorack-postgres -- createdb -U dorack dorack
kubectl exec -i -n dorack statefulset/dorack-postgres -- pg_restore -U dorack -d dorack < dorack.dump

kubectl scale -n dorack deploy/dorack --replicas=1
```

To update, back up, change `ref` and the image `digest` in your overlay to the
new version, and apply the overlay again.
