---
title: API keys
description: How scripts and other services can read the status counts of the nodes you choose.
---

With an API key, a script or another dashboard can read how many of your chosen nodes are in each status. It does not
receive node names, addresses, connections or runbooks, and it cannot add or change nodes.

AI apps use [AI connections](/docs/ai/) instead of API keys.

## Set up the server

External access is off by default. It uses the same domain and settings as AI apps that connect by signing in.

1. Follow [Set up the server](/docs/ai/#set-up-the-server) for AI connections to prepare the domain, the proxy and the
   environment variables. If you use API keys only, you do not need `DORACK_MCP_UI_ORIGIN`.
2. In the proxy, forward `/api/v1/status-summary` to Dorack too.

With Caddy, add this to the `mcp.example.com` block and run `docker compose restart caddy`:

```txt
	handle /api/v1/status-summary {
		reverse_proxy dorack:3001
	}
```

With nginx, add this to the `server` block of `mcp.example.com`:

```nginx
    location = /api/v1/status-summary {
        proxy_pass http://127.0.0.1:18301;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For $remote_addr;
    }
```

Dorack can also answer over HTTPS itself, without a proxy.
[Direct HTTPS](https://github.com/sdin99/dorack/blob/main/scripts/summary-access.md#direct-https) in the repository
explains how to provide and renew the certificate.

## Issue a key

1. Select **Issue key** in **Settings → API keys**.
2. Enter a name, then choose the lifetime and the nodes. A key can last up to 90 days.
3. Select **Review access** to see the response that will be shared. Agree to it and select **Issue key**.
4. Copy the key and store it safely. You cannot see it again after you close this page.
5. Open the key in the list and select **Allow external access**. Review it and select **Allow this key**.

The key does not work until you finish the last step.

## Read the status

```bash
curl -H "Authorization: Bearer <API key>" https://mcp.example.com/api/v1/status-summary
```

```json
{"ok":11,"warn":2,"err":1,"unknown":0,"unmonitored":1,"maintenance":1}
```

| Field | [Status](/docs/monitoring/#statuses) |
| --- | --- |
| `ok` | Healthy |
| `warn` | Warning |
| `err` | Error |
| `unknown` | Unknown |
| `unmonitored` | Not monitored |
| `maintenance` | Maintenance |

Each key can make 6 requests a minute.

| Response | What to check |
| --- | --- |
| `401` | The key is correct, and has not expired or been revoked. |
| `403` | Open the key and finish **Allow external access**. |
| `404` | External access is off or was stopped. [Check](/docs/ai/#when-a-connection-fails) the domain and the IP address of the proxy too. |
| `429` | The key reached its limit. Try again after the number of seconds in the `Retry-After` header. |
| `503` | Dorack cannot reach the database. Check its log. |

## Manage keys

Open a key to see its activity for the last 30 days.

- **To change the nodes**: issue a new key, then revoke the old one.
- **When you archive a node**: archiving any node of a key suspends the key. Restoring the node does not bring the key
  back. Issue a new one.
- **When its maker stops being an administrator**: the key is suspended. Another administrator can issue a new one.
- **If a key leaks**: open the key and select **Revoke key**. The next request is blocked.

**Pause all external reads** stops all API keys and AI connections at once. Select **Review access** and then **Resume
reads** to let the API keys you allowed before work again. For AI connections, see
[Stop access](/docs/ai/#stop-access).

## Keys from earlier versions

API keys from earlier versions, which could read and change nodes, no longer work. Requests with them return `401`.
Move jobs that need only status counts to a new key. There is no replacement for keys that read or changed the list of
nodes.

The key records stay in the database. If you go back to such a version of Dorack, the keys can work again.
