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

To look for a new version, select **Check now** under **Settings → Notifications → New versions**. If you turn
[New versions](/docs/notifications/#new-versions) on, it also appears at the bell. Dorack then shows the steps for your
installation. If you [allow it for the agent](/docs/agent/#update-dorack-from-its-page) on the same server, you can
update right in this window.

On a Linux server, read what changed on the [releases page](https://github.com/sdin99/dorack/releases) and run:

```bash
curl -fsSLO https://github.com/sdin99/dorack/releases/latest/download/update.sh
sh update.sh
```

The script does the following:

1. It downloads the new version while Dorack keeps running.
2. It stops Dorack and backs up the database, the runbooks, and `compose.yaml` to the `backups` folder.
3. It replaces `compose.yaml` and starts the new version. Dorack updates the database when it starts.
4. If the new version does not start, it puts the previous version and its data back. The log of the new version is then
   in `dorack.log` in the backup.

Dorack cannot be reached for a few seconds, or longer with a large database. Your `.env` stays as it is. The script
keeps the last three backups, without `.env`. For a backup on another server, use the commands under
[Back up](#back-up).

If the server goes down during an update, run the script again. It finishes or undoes the update first.

Agents are [updated separately](/docs/agent/#update-or-remove-the-agent).

### When the script stops

In these cases nothing is changed:

| Message | What to do |
| --- | --- |
| `compose.yaml was changed by hand` | Move your changes to `compose.override.yaml`, which Docker Compose reads as well. Then download the original `compose.yaml` with the command in the message. |
| `Dorack was started from …, not from this folder` | Go to that folder. If you use Portainer, [update the stack there](/docs/compose/#install-with-portainer). |
| `Dorack was started with more files than this would use` | Add the line from the message to `.env`, so that the update uses your other files too. |
| `Docker does not answer` | Run it with `sudo`, or as a user who may use Docker. |
| `needs a new major version of PostgreSQL` | Read the steps in the notes of that release. |

### Windows and macOS

[Back up](#back-up) first. Then download the new `compose.yaml` and apply it. In Windows PowerShell, use `curl.exe`
instead of `curl`.

```bash
curl -fsSLO https://github.com/sdin99/dorack/releases/latest/download/compose.yaml
docker compose up -d --wait
```

## Go back to the previous version

The new version may have changed the database, so go back with the version and
the data together. Changes made after the backup are lost.

1. Copy `compose.yaml`, `dorack.dump`, and `runbooks.tar` from the backup you made before the update into the folder of
   Dorack. The backups of the script are in `backups`, with the date and the previous version in their names.
2. Run the [restore](#restore) commands.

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

To update, see [Update](/docs/kubernetes/#update) on the Kubernetes page.

### Back up before each update

Add this component to the overlay, with the same version as the base:

```yaml
components:
  - github.com/sdin99/dorack//deploy/backup?ref=<version>
```

From then on, the database and the runbooks are saved in the volume `dorack-backups` right before another version
starts. The last three backups are kept. If the backup fails, the new version does not start. The Secrets are not
included, so keep a copy of them as above.

The update that adds the component makes no backup. The one after it does.

- **Storage.** The volume is 5 GiB and uses the default storage class of the cluster. To change either, patch the
  PersistentVolumeClaim `dorack-backups` in the overlay, like `dorack-runbooks` in
  [the example](/docs/kubernetes/#3-write-an-overlay).
- **PostgreSQL 18 or later.** The component comes with the tools of PostgreSQL 17, which cannot back up a newer server.
  Set the image to the version of your server:

  ```yaml
  images:
    - name: postgres
      newTag: 18-alpine
  ```

Dorack says in the window of a new version whether the next update can back up. To see what the last backup did:

```bash
kubectl logs -n dorack deploy/dorack -c backup
```

To restore one, copy it to your computer first. Then run the restore commands above.

```bash
kubectl exec -n dorack deploy/dorack -c dorack -- ls /backups
kubectl exec -n dorack deploy/dorack -c dorack -- tar -C /backups/<folder> -cf - . | tar -xf -
```
