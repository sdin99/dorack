---
title: Reverse proxy and HTTPS
description: Put a reverse proxy in front of Dorack and open it over HTTPS.
---

Use HTTPS when you open Dorack from other computers, phones, or agents. A
reverse proxy in front of Dorack handles the certificate and the HTTPS
connection.

If you have no reverse proxy yet, [add Caddy](#add-caddy). Otherwise, connect
[your existing proxy](#connect-an-existing-proxy). Then
[configure Dorack](#configure-dorack). Replace `dorack.example.com` in the
examples with your domain.

## Add Caddy

Caddy obtains and renews the certificate automatically. The domain must point to
this server, and ports 80 and 443 must be reachable from the internet.

Create `compose.override.yaml` next to `compose.yaml`:

```yaml
services:
  caddy:
    image: caddy:2
    restart: unless-stopped
    command: caddy reverse-proxy --from dorack.example.com --to dorack:3001
    ports:
      - "80:80"
      - "443:443"
    volumes:
      - caddy:/data
    networks:
      - app

volumes:
  caddy:
```

### Domains on an internal network

First, point the domain to the internal IP address of the server. Add it to the
DNS settings of your router, or to an internal DNS server such as AdGuard Home or
Pi-hole.

A domain that the internet cannot reach does not get a public certificate. Add
`--internal-certs` to the end of `command`, and Caddy creates its own. After
Caddy starts, copy its root certificate and add it as a trusted certificate on
each device with a browser and each server with an agent:

```bash
docker compose cp caddy:/data/caddy/pki/authorities/local/root.crt .
```

## Connect an existing proxy

The address to forward requests to depends on where the proxy runs:

| Proxy | Forward to |
| --- | --- |
| Installed on the same server | `http://127.0.0.1:18301` |
| A container on the same server | `http://dorack:3001`. Connect the proxy container to the `dorack_app` network. |
| On another server | `http://<Dorack server IP>:18301`. Set [`DORACK_BIND_ADDRESS`](/docs/compose/#open-from-other-computers), and use a firewall so that only the proxy can reach this port. |

This is an example for nginx. Attachments can be up to 25 MB, so the request
size limit must be larger:

```nginx
server {
    listen 443 ssl;
    server_name dorack.example.com;
    ssl_certificate     /etc/nginx/certs/dorack.crt;
    ssl_certificate_key /etc/nginx/certs/dorack.key;
    client_max_body_size 26m;

    location / {
        proxy_pass http://127.0.0.1:18301;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }
}
```

If the proxy asks for its own login, such as SSO or basic authentication,
[exclude the path](/docs/agent/#use-dorack-behind-a-sign-in-proxy) that agents use.

### Kubernetes

An Ingress acts as the reverse proxy. Copy `examples/ingress.yaml` from the
repository and set your hostname and TLS.

## Configure Dorack

Set two values in `.env` and apply them with `docker compose up -d --wait`. On
Kubernetes, add them to the `dorack-app` Secret.

```bash
DORACK_COOKIE_SECURE=true
DORACK_TRUSTED_PROXIES=<address of the proxy>
```

`DORACK_COOKIE_SECURE` sends the session over HTTPS only. After that, always use
the `https://` address.

`DORACK_TRUSTED_PROXIES` is the IP address or range of the proxy. Separate
several entries with commas. If requests pass through several proxies, list all
of them. Without this value, every request appears to come from the proxy, and
all users share one [sign-in limit](/docs/sign-in/#sign-in-limits).

| Proxy | Value |
| --- | --- |
| On the same server as Dorack | The range of the `dorack_app` network |
| On another server | The IP address of that server |
| Kubernetes | The range of the Pod network |

To see the range of the `dorack_app` network:

```bash
docker network inspect dorack_app --format '{{(index .IPAM.Config 0).Subnet}}'
```

The range can change if you remove the containers with `docker compose down` and
create them again. If the log says `add it to DORACK_TRUSTED_PROXIES`, check the
value again.

:::caution
List only proxies that you run. Dorack believes the `X-Forwarded-For` header of
requests from these addresses, so anyone who can connect from a listed address
can avoid the sign-in limit.
:::

## Connect agents

When you connect an agent, enter `https://dorack.example.com` as the
**Dorack server URL**.
