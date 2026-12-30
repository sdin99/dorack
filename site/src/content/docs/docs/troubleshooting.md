---
title: Troubleshooting
description: What to do when Dorack does not start or you cannot sign in.
---

The log of Dorack usually shows the cause. Run Docker Compose commands in the folder with `compose.yaml`.

```bash
# Docker Compose
docker compose logs --tail 50 dorack

# Kubernetes
kubectl logs -n dorack deploy/dorack --tail 50
```

These problems are covered on their own pages:

- [Reports from an agent stop](/docs/agent/#when-reports-stop)
- [An AI app does not connect](/docs/ai/#when-a-connection-fails)
- [A request with an API key is refused](/docs/api/#read-the-status)
- [Dorack cannot merge Git changes](/docs/git-sync/#when-dorack-cannot-merge)

## An installation command fails

- `Command 'docker' not found` or `docker: command not found`: The server has no Docker.
  [Install Docker](/docs/#requirements).
- `unknown flag: --rm` or `unknown shorthand flag: 'd' in -d`: Docker Compose v2 is missing. On Ubuntu, install it with
  `sudo apt install docker-compose-v2`.
- `permission denied while trying to connect to the Docker daemon socket`: Your account may not use Docker. Run
  `sudo usermod -aG docker $USER`, then sign out and in again.

Then continue with the command that failed.

## Dorack does not start

### Docker Compose

Check the message from `docker compose up -d --wait`.

- `port is already allocated`: Another program uses the port. Change `DORACK_BIND_PORT` in `.env` to another
  number.
- `cannot assign requested address`: Change `DORACK_BIND_ADDRESS` to an IP address of this server.
- `dorack-1 is unhealthy`: Dorack could not start. The log shows the cause.

For messages in the log:

- `password authentication failed`: `POSTGRES_PASSWORD` changed after the installation. Put the previous value back
  in `.env`.
- `postgres not reachable`: The database did not start. Check `docker compose logs postgres`.
- `DORACK_GIT_TOKEN_KEY must be 32 bytes base64`: Use a value from `openssl rand -base64 32`.

### Kubernetes

Check the state with `kubectl get pods -n dorack` and `kubectl describe pod -n dorack`.

- `CreateContainerConfigError`: The `dorack-db` Secret is missing.
  [Create the Secrets](/docs/kubernetes/#2-create-the-secrets).
- `Pending` with `unbound immediate PersistentVolumeClaims`: Set `storageClassName` for the runbooks PVC in your
  overlay.
- `ImagePullBackOff`: Check that the digest in your overlay matches the GHCR package page of that version.
- `Running` but not Ready: Dorack usually cannot reach the database. If the log has `postgres not reachable`, check
  `POSTGRES_HOST` and the database pod.

## The sign-in page comes back after signing in

Over HTTP, the browser does not keep the sign-in session. [Set up HTTPS](/docs/reverse-proxy/) and open the HTTPS
address.

If you have to use HTTP, change `DORACK_COOKIE_SECURE` to `false`. With Docker Compose, edit `.env` and run
`docker compose up -d --wait`. On Kubernetes, run:

```bash
kubectl patch secret dorack-app -n dorack --type=merge \
  -p '{"stringData":{"DORACK_COOKIE_SECURE":"false"}}'
kubectl rollout restart deploy/dorack -n dorack
```

## Where's the initial admin password?

With Docker Compose, it is in `.env`:

```bash
grep DORACK_ADMIN_PASSWORD .env
```

On Kubernetes, it is in the `dorack-app` Secret:

```bash
kubectl get secret -n dorack dorack-app -o jsonpath='{.data.DORACK_ADMIN_PASSWORD}' | base64 -d
```

If you did not set `DORACK_ADMIN_PASSWORD`, Dorack creates a password on the first start and prints it to the log
once. Look for `Initial admin user created` in the log.

This password is for the first sign-in only. If you changed it afterwards, use the new one.

## Lost the admin password

Run this command on the server to print a new password. It signs the administrator out on all devices.

```bash
# Docker Compose
docker compose exec dorack node dist/cli/account.js reset-password

# Kubernetes
kubectl exec -n dorack deploy/dorack -- node dist/cli/account.js reset-password
```

For another user or a lost phone, see [Get back in](/docs/sign-in/#get-back-in).

## Too many attempts, but the password is right

Behind a reverse proxy, Dorack counts the failed sign-ins of all users together until you set
[`DORACK_TRUSTED_PROXIES`](/docs/reverse-proxy/#configure-dorack). Set it. The limit ends after 15 minutes or when
Dorack restarts.

## Everyone is signed out after a restart

If `DORACK_AUTH_SECRET` is empty, Dorack creates a new one on every start. API keys stop working together with the
sign-in sessions. Set a value from this command, then issue new API keys:

```bash
openssl rand -base64 48
```

With Docker Compose, add it to `.env` and run `docker compose up -d --wait`. On Kubernetes, add it to the
`dorack-app` Secret and run `kubectl rollout restart deploy/dorack -n dorack`.

## Something else is wrong

Select **Settings → Send feedback** to report a problem or ask a question on
GitHub. The window also shows the version of Dorack. Leave out passwords, tokens,
and the addresses of your network.
