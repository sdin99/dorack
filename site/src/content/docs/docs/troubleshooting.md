---
title: Troubleshooting
description: Common issues running Dorack and how to fix them.
---

The commands on this page are for an installation on
[Kubernetes](/docs/kubernetes/). With Docker Compose, use these instead:

| Kubernetes | Docker Compose |
| --- | --- |
| `kubectl logs -n dorack deploy/dorack` | `docker compose logs dorack` |
| `kubectl exec -n dorack deploy/dorack --` | `docker compose exec dorack` |
| Edit the `dorack-app` Secret and restart | Edit `.env`, then run `docker compose up -d --wait` |

## The pod never becomes Ready

Run `kubectl describe pod` to see the cause. The most common causes are in the
overlay:

| `kubectl get pods` shows | Cause |
| --- | --- |
| `CreateContainerConfigError` | The `dorack-db` Secret does not exist. It holds `POSTGRES_USERNAME` and `POSTGRES_PASSWORD`, which have no defaults, so the pod cannot start without it. The error message names the missing Secret. The `dorack-app` Secret is optional and does not cause this error. |
| `Pending`, with the event `pod has unbound immediate PersistentVolumeClaims` | The runbooks PVC has no storage class. The base does not set one; set it in your overlay. |
| `ImagePullBackOff` | The pinned image cannot be pulled. If you pinned a digest, compare it with the GHCR package page for that version. A digest that no tag points to can be deleted from the registry. |

If the pod is Running but not Ready, check the logs. The readiness probe calls
`/api/health`. The usual cause is that PostgreSQL is unreachable: the api
retries migrations for up to 60 seconds and logs each attempt as
`[migrate] postgres not reachable`.

## Login succeeds but the next request is 401

The login form returns `POST /api/auth/login → 200`, and the next request
returns `GET /api/auth/me → 401`.

**Cause:** you are connecting over plain HTTP, for example through
`kubectl port-forward`. The session cookie is marked `Secure`, so the browser
does not send it over HTTP.

**Fix:** use one of these options.

- [Set up HTTPS](/docs/reverse-proxy/).
- For local testing, set `DORACK_COOKIE_SECURE: "false"` in the `dorack-app`
  Secret and restart:

```bash
kubectl patch secret dorack-app -n dorack --type=merge \
  -p '{"stringData":{"DORACK_COOKIE_SECURE":"false"}}'
kubectl rollout restart deploy/dorack -n dorack
```

## `relation "auth.users" does not exist`

The api runs migrations when it starts, so this error means the migration
failed. Check the api logs for the cause; it is usually that the database is
unreachable. To run migrations by hand:

```bash
kubectl exec -n dorack deploy/dorack -- node dist/db/migrate.js
```

This runs the same migration code the api runs at startup. Migrations that
have already been applied are skipped.

## Where's the initial admin password?

If you did not set `DORACK_ADMIN_PASSWORD`, the api generates a password on
first start and prints it to the log:

```bash
kubectl logs -n dorack deploy/dorack | grep -A5 "Initial admin"
```

The password is printed only when the admin user is created. Restarting the
pod does not print it again.

## Lost the admin password

Run this command on the server. It prints a new password and ends all sessions
of the admin user.

```bash
kubectl exec -n dorack deploy/dorack -- node dist/cli/account.js reset-password
```

For other users or a lost phone, see
[Get back in](/docs/sign-in/#get-back-in).

## Too many attempts, but the password is right

Dorack is behind a reverse proxy and counts everyone as one visitor. Set
[`DORACK_TRUSTED_PROXIES`](/docs/reverse-proxy/#configure-dorack). The limit ends
after 15 minutes or when Dorack restarts.

## Everyone got logged out after a pod restart

`DORACK_AUTH_SECRET` is not set, so the api generates a new one on each start.
Existing sessions stop working, and so do all API keys: scripts get `401`. Set
it in the `dorack-app` Secret, then create new API keys:

```bash
openssl rand -base64 48
# add the output as DORACK_AUTH_SECRET in dorack-app, then:
kubectl rollout restart deploy/dorack -n dorack
```
