---
title: Agent
description: Install dorack-agent on a Linux server to report its state, installed versions, and Docker containers.
---

`dorack-agent` is a small service for Linux servers. It collects the state of
the server and sends it to sorack every 5 seconds. It opens no port and does not
accept remote commands.

Use it for hosts, VMs, and containers that run systemd, such as LXC containers.
For anything else, use a TCP or HTTP check.

## What it sends

| Data | When |
| --- | --- |
| CPU, memory, and disk use, uptime | Every 5 seconds |
| Server name, operating system, kernel, IP addresses, versions of installed packages that sorack knows | At startup, then every 10 minutes |
| Docker containers: name, image, state, and version labels | Only after you turn it on |

Run `sudo dorack-agent show` on the server to see the exact content.

## Requirements

- Linux with systemd on x86-64, ARM64, or 32-bit ARM
- Root access for the installation
- Outbound access from the server to sorack, and to GitHub during installation

## Install the agent

For a new server, keep **Connect an agent after adding** selected when you add
the node. The install command then opens right away, so continue with step 3.

1. Open the node in sorack, select the **Monitoring** tab, and open the first
   check.
2. Turn on **Enable check** and keep **Agent** as the check method.
3. Check **Dorack server URL**. The target server must be able to reach this
   address, so a local address such as `localhost` does not work.
4. Select **Copy command** and run the command on the server within 15 minutes.
   Each command works once.

The window shows **Reporting** when the first data arrives. The installer checks
the SHA-256 of the program before it installs anything.

The agent runs as its own account, `dorack-agent`, without root privileges. It
signs every report with a key that is created on the server and does not leave it.

Use HTTPS for sorack where you can. Over plain HTTP the signature still prevents
tampering, but others on the network can read the reports.

## List Docker containers

Select **Collect Docker container information** before you copy the command, or
turn it on later:

```bash
sudo dorack-agent docker on   # or: docker off
```

Access to the Docker socket is equivalent to root. The agent does not get this
access. A second service without network access, `dorack-agent-docker`, reads the
list and passes it on. Environment variables, commands, and mounts are not
collected.

The containers appear on the node's overview. Select **Add to map** to create a
node for one of them. You can also pick one from the list when you add a node
below that server. Its state comes from the agent on the parent node.

## When reports stop

| State | Meaning | Alert |
| --- | --- | --- |
| Signal late | No data for 15 seconds | No |
| Signal lost | No data for 1 minute. You can set 30 seconds or 3 minutes. | Yes |
| Only the agent stopped | No data, but the server check port answers | No |
| Two servers report as the same agent | A server with an agent was cloned | No |

**Server check port** is optional. Set it to a port that is always open on the
server, for example 22 for SSH, so that sorack can tell a stopped agent from a
server that is down.

If you cloned a server, select **Reconnect** and run the new command on the
server that the node represents. The agent on the other server stops.

If the agent does not connect or stops reporting, check its log on the server:

```bash
systemctl status dorack-agent
journalctl -u dorack-agent -n 50
```

If data arrives but the status of the node does not change, check that
`SORACK_HEALTH_ENABLED` is not set to `false`.

## Use sorack behind a sign-in proxy

If a reverse proxy asks for a sign-in before it forwards requests (SSO, forward
authentication, or basic authentication), let requests to `/api/agent/` pass
without it. The agent cannot sign in through a browser.

sorack authenticates these requests itself, with the one-time code or the
signature of the agent. Exclude only this path, including the trailing slash.
`/api/agents` belongs to the management API and must stay protected.

## Update or remove the agent

To update, run the installer without options. The connection and the Docker
setting are kept.

```bash
curl -fsSL https://github.com/sdin99/sorack/releases/download/agent-v0.1.0/install.sh | sudo sh
```

To remove the agent, its key, and its account:

```bash
sudo dorack-agent uninstall
```

Then select **Disconnect** in the monitoring settings of the node. Otherwise
sorack reports the signal as lost.

All agents are listed under **Settings → Operations → Agents**.
