---
title: Sign-in
description: Two-factor authentication, sign-in limits, and how to get back in.
---

Dorack signs you in with a username and a password. You can add a second step
that asks for a code from an authenticator app.

## Turn on two-factor authentication

Any authenticator app that supports time-based codes works. Dorack needs no
internet connection for this.

`DORACK_AUTH_SECRET` must be [set](/docs/configuration/#auth) first. Without it,
the authenticator key would become unreadable at the next restart.

1. Open **Settings → Account** and select **Turn on** next to **Two-factor
   authentication**.
2. Enter your current password.
3. Scan the QR code with the app, then type the 6-digit code it shows. If you
   cannot scan the code, type the key next to it into the app.
4. Save the eight recovery codes, then select **Turn on**.

Nothing changes until the last step. Turning it on ends your sessions on other
devices. API keys, AI connections, and agents keep working.

If Dorack reports that the clocks are apart, correct the time on the server or
the phone. Codes are valid for 30 seconds, with 30 seconds of tolerance on
either side.

## Recovery codes

A recovery code replaces the code from the app when you do not have your phone.
On the sign-in screen, select **Use a recovery code**. Each one works once.

**Settings → Account** shows how many are left. Select **Replace** to get eight
new ones. The old codes stop working when you save the new ones.

## Get back in

If you cannot sign in, run one of these commands on the server. Both end all
sessions of the user and keep nodes, runbooks, and connections.

| Lost | Command |
|---|---|
| The phone and the recovery codes | `disable-2fa` |
| The password | `reset-password` |

With Docker, use the name of the Dorack container:

```bash
docker exec <container> node dist/cli/account.js disable-2fa
```

With Kubernetes:

```bash
kubectl exec -n dorack deploy/dorack -- node dist/cli/account.js disable-2fa
```

`reset-password` prints a new password once. It does not turn off two-factor
authentication. Both commands apply to `DORACK_ADMIN_USERNAME`. For another
user, add the username at the end.

## Sign-in limits

| Limit | Counted per |
|---|---|
| 10 failed sign-ins in 15 minutes | Address of the visitor |
| 5 wrong codes in 15 minutes | User |

A recovery code still works after five wrong codes. A restart clears both
counts.

If someone enters the right password but not the right code, Dorack tells you
the next time you sign in. Change your password if that was not you.

## Behind a reverse proxy

Dorack counts failed sign-ins by the address that connects to it. Behind a
reverse proxy that is always the address of the proxy, so everyone shares one
limit, and one person can lock out the others.

Set `DORACK_TRUSTED_PROXIES` to the address of the proxy. Dorack then reads the
address of the visitor from the `X-Forwarded-For` header that the proxy adds.
Separate several entries with commas. Ranges are allowed:

```bash
DORACK_TRUSTED_PROXIES=192.0.2.10,198.51.100.0/24
```

With several proxies in a row, list all of them. For an ingress controller in
Kubernetes, use the Pod network range, because the address of its Pod changes.

:::caution
List only proxies that you run. Dorack believes whatever address these
connections report, so anyone who can connect from a listed address can avoid
the limit.
:::
