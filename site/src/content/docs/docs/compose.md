---
title: Docker Compose
description: Settings, addresses, logs, and removal of Dorack installed with Docker Compose.
---

To install Dorack, see [Quickstart](/docs/#1-install). Run the commands on this
page in the folder that contains `compose.yaml`.

## Files and data

| Name | Contents |
| --- | --- |
| `compose.yaml` | Downloaded from a release. An update replaces it, so do not edit it. |
| `.env` | Passwords, encryption keys, and settings. |
| `compose.override.yaml` | A file you create to add containers or change the setup. |
| Volume `dorack_pgdata` | The database. |
| Volume `dorack_runbooks` | Runbooks and their attachments. |

## Change settings

Add [environment variables](/docs/configuration/) to `.env`, then apply them
with this command. `docker compose restart` does not apply changed settings.

```bash
docker compose up -d --wait
```

Put a value that contains `$` in single quotes.

These two values are used only during installation. Do not change them later:

- `DORACK_ADMIN_PASSWORD`: change your password under **Settings → Account**.
- `POSTGRES_PASSWORD`: if you change only this value, Dorack can no longer
  connect to the database.

## Open from other computers

By default, you can open Dorack only on the server where you installed it. An
[SSH connection](/docs/#2-sign-in) is enough to open it from your own computer.

To open it from several computers, or to connect agents on other servers, set up
a [reverse proxy and HTTPS](/docs/reverse-proxy/).

On an internal network that you trust, you can also use the IP address of the
server without HTTPS. Add it to `.env`:

```bash
DORACK_BIND_ADDRESS=192.0.2.10
```

Then apply the setting:

```bash
docker compose up -d --wait
```

Open `http://192.0.2.10:18301`. The `localhost` address stops working, also
over SSH. To change the port, set `DORACK_BIND_PORT`.

:::caution
HTTP does not encrypt your password or session. Do not expose this address to
the internet. Firewall rules on the server, such as those of `ufw`, may not
apply to ports that Docker opens.
:::

## Status and logs

| Task | Command |
| --- | --- |
| Check the status | `docker compose ps` |
| Follow the log | `docker compose logs -f dorack` |
| Stop | `docker compose stop` |
| Start again | `docker compose start` |

Dorack starts again when the server reboots, unless you stopped it yourself.

## Install on Windows

Install Docker Desktop and run these commands in PowerShell:

```powershell
mkdir dorack; cd dorack
curl.exe -fsSLO https://github.com/sdin99/dorack/releases/latest/download/compose.yaml
docker compose run --rm init | Add-Content .env
docker compose up -d --wait
```

Do not use `>> .env`. Windows PowerShell 5.1 saves the file as UTF-16, which
Docker cannot read. Run the [backup and restore](/docs/backup/) commands in a
WSL terminal.

## Remove Dorack

To remove the containers and keep the data in the volumes:

```bash
docker compose down
```

To remove the data as well:

```bash
docker compose down -v
```

:::danger
`-v` deletes the database and the runbooks. Without a backup, you cannot get
them back.
:::
