<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="site/src/assets/dorack-dark.svg">
  <img src="site/src/assets/dorack-light.svg" alt="Dorack" width="190">
</picture>

# Your infrastructure topology at a glance

Dorack brings together the status, connections and runbooks of your servers,<br>
virtual machines, Kubernetes and apps. Open source and self-hosted.

[**Install**](#install) · [Documentation](https://dorack.dev/docs/) · [dorack.dev](https://dorack.dev) · [Releases](https://github.com/sdin99/dorack/releases)

English · [한국어](readme/README.ko.md) · [日本語](readme/README.ja.md) · [简体中文](readme/README.zh-CN.md) · [Deutsch](readme/README.de.md)

[![Release](https://img.shields.io/github/v/release/sdin99/dorack?label=release&color=155cc5)](https://github.com/sdin99/dorack/releases)
[![Tests](https://github.com/sdin99/dorack/actions/workflows/e2e.yml/badge.svg?branch=main)](https://github.com/sdin99/dorack/actions/workflows/e2e.yml)
[![License](https://img.shields.io/badge/license-AGPL--3.0-155cc5)](LICENSE)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="readme/images/map-en-dark.webp">
  <img src="readme/images/map-en-light.webp" alt="A topology with a router, three hosts, shares, a virtual machine and containers. The panel of the selected host shows its checks and its CPU, memory and disk use.">
</picture>

## What it does

### See what depends on what

Add your hosts, virtual machines, containers, shares and apps to the topology and connect them. Open a node, and
**Impact** lists everything that is affected if it stops.

### One failure, one message

When a server takes other things down with it, Dorack names the cause and lists the rest below it. You can receive
this in Discord, Telegram, Slack, Microsoft Teams, ntfy or by email, or pass it to another program with a webhook.

### Keep the fix next to the node

Write runbooks in Markdown and link them to nodes. Open a node that failed, and its runbook is right there. You can
sync runbooks with a Git repository and look back through earlier versions.

<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="readme/images/alerts-en-dark.webp">
  <img src="readme/images/alerts-en-light.webp" alt="One alert: the NAS failed, and four checks failed along with it" width="49%">
</picture>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="readme/images/runbook-en-dark.webp">
  <img src="readme/images/runbook-en-light.webp" alt="A runbook for restoring a database, with links to the nodes it mentions" width="49%">
</picture>

</div>

### Show AI only the nodes you pick

Connect Claude or Codex over MCP. You choose which nodes to share and for how long, and whether AI can only read
or also change runbooks and nodes, with or without your approval. Everything is off until you turn it on.

## What it can check

| What | How |
| --- | --- |
| **Linux and Windows servers** | [dorack-agent](https://dorack.dev/docs/agent/) sends CPU, memory, disk and GPU use every 5 seconds, and Dorack keeps [a year of it](https://dorack.dev/docs/monitoring/#usage-history). It opens no port and runs no commands from Dorack. |
| **Devices without an agent** | TCP and HTTP checks confirm that they respond. |
| **Platforms** | [Kubernetes, Proxmox VE, PostgreSQL, CloudNativePG and node_exporter](https://dorack.dev/docs/adapters/) |
| **AI servers** | [Ollama, vLLM, llama.cpp, ComfyUI and seven more](https://dorack.dev/docs/ai-servers/), from only their address. MCP servers too. |
| **Scheduled jobs** | A certificate renewal or a database dump [sends a signal when it ends](https://dorack.dev/docs/jobs/), and Dorack tells you if it failed or never came. |

## Install

You need an x86-64 or ARM64 server with Docker and Docker Compose v2.

```bash
mkdir -m 700 dorack && cd dorack
curl -fsSLO https://github.com/sdin99/dorack/releases/latest/download/compose.yaml
docker compose run --rm init >> .env
docker compose up -d --wait
```

Open <http://localhost:18301> on the server and sign in as `admin`. The password is `DORACK_ADMIN_PASSWORD` in `.env`.
To open the same address on your own computer, first run `ssh -L 18301:localhost:18301 user@server` there.

Keep a private copy of `.env` with your backups: it holds the encryption keys.

- [Open it from other computers](https://dorack.dev/docs/compose/#open-from-other-computers)
- [Install on Windows](https://dorack.dev/docs/compose/#install-on-windows) or on [Kubernetes](https://dorack.dev/docs/kubernetes/)
- [Back up and update](https://dorack.dev/docs/backup/)
- [Add other people](https://dorack.dev/docs/users/) as administrators, editors or viewers, and see who changed what
- [Turn on two-factor authentication](https://dorack.dev/docs/sign-in/), or [get back in](https://dorack.dev/docs/troubleshooting/#lost-the-admin-password) without the password

Dorack has not reached version 1.0 yet. Read the [release notes](https://github.com/sdin99/dorack/releases) before you
update. The app is in English and Korean, with German, Japanese and Simplified Chinese in beta. The documentation is in English and Korean.

## Take part

Ask a question or show how you use Dorack in the [discussions](https://github.com/sdin99/dorack/discussions). Report a problem or suggest a
feature in an [issue](https://github.com/sdin99/dorack/issues/new/choose). Leave out passwords, tokens and the addresses of your
network. Please report a security flaw [in private](SECURITY.md).

To build Dorack or change it, start with [Developing Dorack](DEVELOPMENT.md).

## License

The server, the web app and the remote MCP server are licensed under the [GNU AGPL, version 3 only](LICENSE). The
standalone [PC adapter](web/public/dorack-pc.mjs) is under [Apache 2.0](LICENSES/Apache-2.0.txt). See
[licensing](LICENSING.md) before you publish an image or offer a modified version as a service, and the
[brand guidelines](TRADEMARKS.md) for the name and the logo.
