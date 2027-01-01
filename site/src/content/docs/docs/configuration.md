---
title: Environment variables
description: The environment variables that configure Dorack, with their default values.
---

Server settings of Dorack are environment variables. With Docker Compose, put them in `.env`. On Kubernetes, put
them in the `dorack-app` Secret. A change applies after Dorack restarts. With Docker Compose, run
`docker compose up -d --wait`.

Dorack uses the default for any variable you do not set. A default of `—` means that the variable is empty.

## Auth

| Variable | Default | Description |
| --- | --- | --- |
| `DORACK_AUTH_SECRET` | Random | Encryption key that protects sign-in sessions, API keys, two-factor authentication and the addresses of notification channels. Create it with `openssl rand -base64 48`. |
| `DORACK_ADMIN_USERNAME` | `admin` | Username of the first administrator |
| `DORACK_ADMIN_PASSWORD` | Random | Password of the first administrator. If it is empty, Dorack creates one on the first start and prints it to the log once. |
| `DORACK_COOKIE_SECURE` | `true` | Sends the sign-in session over HTTPS only. Change it to `false` only when you open Dorack over HTTP. |
| `DORACK_TRUSTED_PROXIES` | — | IP addresses or ranges of your reverse proxies, separated by commas. See [Reverse proxy and HTTPS](/docs/reverse-proxy/#configure-dorack). |
| `DORACK_ALLOWED_ORIGINS` | — | Addresses of the web interface to allow when it is served from a different address than the API, separated by commas. |

:::caution[Keep `DORACK_AUTH_SECRET` fixed]
If this value is empty or an example value, Dorack creates a new one on every start. Each restart then signs
everyone out, and API keys and [two-factor](/docs/sign-in/) codes stop working. AI connections, external
access for API keys and [notifications](/docs/notifications/) stay off too.

Changing the value later has the same effect, so set it once when you install. With Docker Compose, `init` creates
it for you. If you run several copies of Dorack, use the same value for all of them.
:::

## Address and port

`DORACK_BIND_ADDRESS`, `DORACK_BIND_PORT`, and `DORACK_ENV_FILE` are for Docker Compose only.

| Variable | Default | Description |
| --- | --- | --- |
| `DORACK_BIND_ADDRESS` | `127.0.0.1` | IP address of the server where Dorack opens. Change it to [open Dorack from other computers](/docs/compose/#open-from-other-computers). |
| `DORACK_BIND_PORT` | `18301` | Port of the server where Dorack opens |
| `DORACK_ENV_FILE` | `.env` | Name of the file with the settings, for [Portainer](/docs/compose/#install-with-portainer) |
| `PORT` | `3001` | Port inside the container. It cannot be changed with Docker Compose. |

## Health collector

| Variable | Default | Description |
| --- | --- | --- |
| `DORACK_HEALTH_ENABLED` | `true` | Set it to `false` to stop all automatic checks. |
| `DORACK_HEALTH_INTERVAL_MS` | `30000` | Check interval in milliseconds |
| `DORACK_HEALTH_TIMEOUT_MS` | `5000` | Timeout of a check in milliseconds. Each check can override it. |
| `DORACK_HEALTH_FRESHNESS_MULTIPLIER` | `2` | How long a result stays valid, as a multiple of the check interval. A whole number from 2 to 10. Each check can override it. |

## Integrations

[Integrations](/docs/adapters/) explains how to set these up.

| Variable | Default | Description |
| --- | --- | --- |
| `DORACK_PROXMOX_USER` | — | ID of the Proxmox VE API token, for example `dorack@pve!dorack` |
| `DORACK_PROXMOX_TOKEN` | — | Value of the Proxmox VE API token |
| `DORACK_PROXMOX_INSECURE` | `false` | Set it to `true` to skip the certificate check of Proxmox VE. Use it only with a self-signed certificate. |
| `DORACK_PROXMOX_HOST` | — | Address of Proxmox VE when neither the check nor the node has one |
| `DORACK_PROXMOX_NODE` | — | PVE node name when the check does not have one |
| `DORACK_PG_TARGETS` | — | [List](/docs/adapters/#postgresql) of PostgreSQL databases to check by signing in (JSON) |

## AI connections and API keys

[AI connections](/docs/ai/#set-up-the-server) that sign in and [API keys](/docs/api/#set-up-the-server) share these
settings. Connections with a [token](/docs/ai/#connect-with-a-token) do not need them.

| Variable | Default | Description |
| --- | --- | --- |
| `DORACK_SUMMARY_API_ENABLED` | `false` | Set it to `true` to turn on external access. |
| `DORACK_SUMMARY_HOST` | — | Domain used only for external access, for example `mcp.example.com`. Add the port if it is not 443. |
| `DORACK_MCP_UI_ORIGIN` | — | [Address](/docs/ai/#configure-dorack) of the web interface. API keys do not need it. |
| `DORACK_SUMMARY_TRANSPORT` | `proxy` | With `proxy`, requests come through a reverse proxy. With `direct`, Dorack answers over HTTPS itself. |
| `DORACK_SUMMARY_TRUSTED_PROXY_IP` | — | One IP address, that of the reverse proxy. Required with `proxy`. |
| `DORACK_SUMMARY_TLS_DIR` | — | Absolute path of the folder with `fullchain.pem` and `privkey.pem`. Required with `direct`. |
| `DORACK_SUMMARY_TLS_BIND` | `127.0.0.1` | IP address that accepts HTTPS connections with `direct` |
| `DORACK_SUMMARY_TLS_PORT` | `8443` | Port that accepts HTTPS connections with `direct` |

Leave `DORACK_SUMMARY_TLS_*` empty with `proxy`, and `DORACK_SUMMARY_TRUSTED_PROXY_IP` empty with `direct`. If both
are set, external access stays off.

## Git sync for runbooks

If you connected the repository in the [settings](/docs/git-sync/), you need only `DORACK_GIT_TOKEN_KEY`. The other
variables connect a repository without the settings page.

| Variable | Default | Description |
| --- | --- | --- |
| `DORACK_GIT_TOKEN_KEY` | Random | Key that encrypts the access token saved in the settings. Create it with `openssl rand -base64 32`. If it is empty, you have to enter the token again after a restart. |
| `DORACK_GIT_ENABLED` | — | Set it to `true` to connect a repository with environment variables. |
| `DORACK_GIT_REMOTE` | — | HTTPS address of the repository |
| `DORACK_GIT_BRANCH` | `main` | Branch |
| `DORACK_GIT_USERNAME` | — | User name on the Git server. Leave it empty for GitHub. |
| `DORACK_GIT_TOKEN` | — | Access token that can write to the repository |
| `DORACK_GIT_AUTHOR_NAME` | `dorack` | Name of the commit author |
| `DORACK_GIT_AUTHOR_EMAIL` | `dorack@localhost` | Email address of the commit author |

You cannot change a field in the settings when an environment variable sets it. The environment variable wins over
a value saved in the settings.

## Postgres (required)

With Docker Compose, only `POSTGRES_PASSWORD` is in `.env`. `compose.yaml` sets the others and they cannot be
changed. On Kubernetes, the user name and the password go in the `dorack-db` Secret.

| Variable | Default | Description |
| --- | --- | --- |
| `POSTGRES_HOST` | In-cluster address | Address of the database server |
| `POSTGRES_PORT` | `5432` | Port |
| `POSTGRES_DB` | `dorack` | Database name |
| `POSTGRES_USERNAME` | — | User name. Required. |
| `POSTGRES_PASSWORD` | — | Password. Required. |

The default of `POSTGRES_HOST` is `dorack-postgres.dorack.svc.cluster.local`, the address of the database from
`deploy/postgres`.

## Runbooks & misc

| Variable | Default | Description |
| --- | --- | --- |
| `DORACK_RUNBOOKS_DIR` | `/runbooks` | Folder where runbook files are stored. It cannot be changed with Docker Compose. |
