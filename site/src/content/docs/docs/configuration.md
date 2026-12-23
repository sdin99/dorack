---
title: Environment variables
description: Environment variables that configure Dorack.
---

Dorack reads its configuration from environment variables. With Docker Compose,
set them in `.env`. On Kubernetes, use the `dorack-app` Secret. The complete list
is in [`api/.env.example`](https://github.com/sdin99/dorack/blob/main/api/.env.example).
The most common ones are below.

## Postgres (required)

| Variable            | Default     | Notes                       |
| ------------------- | ----------- | --------------------------- |
| `POSTGRES_HOST`     | `localhost` |                             |
| `POSTGRES_PORT`     | `5432`      |                             |
| `POSTGRES_DB`       | `dorack`    |                             |
| `POSTGRES_USERNAME` | `dorack`    |                             |
| `POSTGRES_PASSWORD` | —           | Required.                   |

## Auth

| Variable                 | Default | Notes                                                                 |
| ------------------------ | ------- | --------------------------------------------------------------------- |
| `DORACK_AUTH_SECRET`     | Random  | Secret used when hashing session tokens and API keys. Set it; see the caution below. Generate one with `openssl rand -base64 48`. |
| `DORACK_ADMIN_USERNAME`  | `admin` | Initial admin user.                                                   |
| `DORACK_ADMIN_PASSWORD`  | Random  | If unset, a password is generated on first start and printed to the log once. |
| `DORACK_COOKIE_SECURE`   | `true`  | Set to `false` only when serving over plain HTTP locally.             |
| `DORACK_ALLOWED_ORIGINS` | —       | Comma-separated CORS allowlist. Needed only if the web UI is served from a different origin than the api. |
| `DORACK_TRUSTED_PROXIES` | —       | Addresses or ranges of your reverse proxies, separated by commas. See [Reverse proxy and HTTPS](/docs/reverse-proxy/#configure-dorack). |

:::caution[Set `DORACK_AUTH_SECRET` before you create API keys]
Blank values and the published Compose and Kubernetes placeholders count
as unset. External summary and MCP access stay off in that case. Use one
secret per installation and share it across replicas.

If `DORACK_AUTH_SECRET` is not set, the api generates a new value each time it
starts. After a restart, every session ends and every API key stops working
(requests return `401`). You then have to create new keys and update every tool
that uses them. Codes for [two-factor authentication](/docs/sign-in/) stop
working too; recovery codes still work.

If you set `DORACK_AUTH_SECRET` after keys already exist, those keys stop
working in the same way. Set it first.
:::

## Health collector

| Variable                     | Default | Notes                                       |
| ---------------------------- | ------- | ------------------------------------------- |
| `DORACK_HEALTH_ENABLED`      | `true`  | Set to `false` to turn off the collector.   |
| `DORACK_HEALTH_INTERVAL_MS`  | `30000` | How often to check (the dev manifest uses 5000). |
| `DORACK_HEALTH_FRESHNESS_MULTIPLIER` | `2` | Results remain current for 2 to 10 effective check intervals. Individual checks can override this default. |
| `DORACK_HEALTH_TIMEOUT_MS`   | `5000`  | Timeout for each probe. A probe can override it. |

## Runbooks & misc

| Variable               | Default | Notes                                            |
| ---------------------- | ------- | ------------------------------------------------ |
| `DORACK_RUNBOOKS_DIR`  | —       | Directory for runbook `.md` files.               |
| `PORT`                 | `3001`  | API port.                                        |

## Git sync for runbooks

Git sync is optional. Without it, the files in `DORACK_RUNBOOKS_DIR` are the
source of truth and the database caches them. A git remote is an optional
layer on top of that directory.

| Variable                   | Default  | Notes                                              |
| -------------------------- | -------- | -------------------------------------------------- |
| `DORACK_GIT_ENABLED`       | —        | Required when you configure git with environment variables. See below. |
| `DORACK_GIT_REMOTE`        | —        | Clone and push URL.                                 |
| `DORACK_GIT_BRANCH`        | `main`   |                                                     |
| `DORACK_GIT_USERNAME`      | —        | For GitHub, any non-empty value. The token authenticates. |
| `DORACK_GIT_TOKEN`         | —        | Personal access token with write access to the repository. |
| `DORACK_GIT_AUTHOR_NAME`   | `dorack` | Commit author.                                      |
| `DORACK_GIT_AUTHOR_EMAIL`  | —        |                                                     |

:::caution[Set `DORACK_GIT_ENABLED=true` when you configure git with environment variables]
Git sync is turned on by a setting stored in the database, which the Settings
screen writes. If you configure Dorack only with environment variables, that
setting does not exist and git sync stays off.

If you set only `DORACK_GIT_REMOTE` and `DORACK_GIT_TOKEN`, Dorack does not
sync, and `/api/git/pull` returns `412 not configured`.
:::

Environment variables take precedence over values saved in the Settings
screen, one field at a time. The Settings screen disables fields that are set
by an environment variable and shows where each value comes from. If you set a
field in the UI and later set it with an environment variable, the environment
variable is used.

`DORACK_GIT_TOKEN_KEY` encrypts a token that is saved through the Settings
screen and stored in the database. If you configure git only with environment
variables, you do not need it. If you set it, it must be exactly 32 bytes,
base64-encoded (`openssl rand -base64 32`); otherwise the api does not start.

### Connect a remote from the settings page

Open **Settings → Runbook storage**, choose **Git sync**, and enter the remote.
When you save, Dorack asks the remote whether the address and the token work,
and shows the reason if they do not. The next step depends on where your
runbooks are.

**The runbooks are in the remote.** While the runbooks directory is empty, the
page shows a **Get from remote** button. It brings in the runbooks from the
configured branch.

**The runbooks are on this server.** If the runbooks directory has files and is
not yet a git repository, the page shows an **Adopt into remote** button. It commits the existing files and pushes them. If the remote
already has commits, Dorack merges the two histories. If both sides have a file
with the same name, Dorack stops without changing anything and lists the
conflicting files.

### When a push fails

The commit stays on the server. Fix the cause and select **push** to send it
again.

### When the remote has changed too

Select **pull**, then **push**. Pull merges the commits on the remote with the
ones on the server:

- Edits to different runbooks, or to different parts of one runbook, are merged
  automatically. Dorack names the runbooks that both sides edited so that you can
  check the result.
- If both sides changed the same part, Dorack shows the two versions and asks
  which one to keep. The other version stays in the Git history.

Commit your changes before you pull. If someone replaced the history on the
remote, Dorack cannot merge it. Create a branch on the settings page and push it,
merge it on the remote, then switch back to the original branch and pull.

### Move to another repository

Save the new address while the old repository still exists. Dorack keeps only
recent history on the server, so it reads the rest from the old repository when
you save. Later pushes go to the new address only.

Credentials for optional adapters, such as Proxmox, are described in
[Probes & adapters](/docs/adapters/).
