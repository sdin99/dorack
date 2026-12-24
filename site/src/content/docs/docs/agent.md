---
title: Agent
description: Install dorack-agent on a Linux or Windows server to report its state, installed versions, and Docker containers.
---

`dorack-agent` is a small service for Linux and Windows servers. It collects the
state of the server and sends it to Dorack every 5 seconds. It opens no port and
does not accept remote commands.

Use it for Linux hosts, VMs, and containers that run systemd, such as LXC
containers, and for Windows computers that are always on. For anything else, use
a TCP or HTTP check.

## What it sends

| Data | When |
| --- | --- |
| CPU, memory, and disk use, uptime | Every 5 seconds |
| [GPU](#gpus): name, use, VRAM, temperature, and power | Every 5 seconds, on servers that have one |
| Server name, operating system, kernel, CPU type and count, kind of virtualization, IP and MAC addresses, versions of installed programs that Dorack knows | At startup, then every 10 minutes |
| Docker containers on Linux: name, image, state, and version labels | Only after you turn it on |

Disk use is that of the root (`/`) file system on Linux, and of the drive that
Windows is installed on.

Run this on the server to see the exact content. On Windows, use PowerShell as
administrator.

```bash
sudo dorack-agent show
```

```powershell
& "$env:ProgramFiles\dorack-agent\dorack-agent.exe" show
```

## Fields that fill themselves

The empty fields in the overview of the node show the collected values, with a
circular arrow icon on the right. A value you typed stays. Select **Restore
auto** to return to the collected one.

- **IP:** if the server has several addresses, this is the IPv4 address of the
  network card that leads to the default gateway. Type the address if you use
  another one.
- **Software versions:** shown for the [software you registered](/docs/map/#register-software)
  on the node.
  - **Linux:** the agent finds containerd, Docker, Grafana, Jellyfin, kubelet,
    nginx, PostgreSQL, Prometheus, and Redis installed as packages. With Docker
    collection on, it also finds programs that run from their official image.
  - **Windows:** it finds Grafana, Jellyfin, and PostgreSQL in the list of
    installed apps.
  - **Ollama and Magnitude while they run:** the agent asks them for their version
    from inside the server, on ports 11434 and 10100 of `127.0.0.1`. So it is
    shown even if they are not open to the network.
  - A program that is installed in several versions is left out.
- **GPU and VRAM:** the names and the total memory of the GPUs that were found.

## Requirements

- One of these systems:
  - Linux with systemd on x86-64, ARM64, or 32-bit ARM
  - Windows 10 version 1809 or later, Windows 11, or Windows Server 2019 or
    later, on x64
- Root or Windows administrator access for the installation
- Outbound access from the server to Dorack, and to GitHub during installation

## Install the agent

For a new server, keep **Connect an agent after adding** selected when you add
the node. The install command then opens right away, so continue with step 3.

1. Open the node in Dorack, select the **Monitoring** tab, and open the first
   check.
2. Turn on **Enable check** and keep **Agent** as the check method.
3. Select the **Operating system** of the target server.
4. Check **Dorack server URL**. The target server must be able to reach this
   address, so a local address such as `localhost` does not work.
5. Select **Copy command** and run the command on the server within 15 minutes.
   Each command works once. On Windows, right-click PowerShell, select **Run as
   administrator**, and run the command in that window.

The window shows **Reporting** when the first data arrives. The installer checks
the SHA-256 of the program before it installs anything.

The agent runs as its own account without root or administrator privileges:
`dorack-agent` on Linux and `NT SERVICE\dorack-agent` on Windows. It signs every
report with a key that is created on the server and does not leave it.

Use HTTPS for Dorack where you can. Over plain HTTP the signature still prevents
tampering, but others on the network can read the reports.

### Good to know on Windows

- The program is not code-signed yet, so Windows 11 with **Smart App Control**
  turned on may block it. Smart App Control has no exceptions for single apps. If
  it blocks the agent, use a TCP or HTTP check for that computer.
- When the computer goes to sleep, the reports stop and Dorack reports the signal
  as lost. Use the agent on computers that are always on.
- Containers in Docker Desktop are not listed.

## GPUs

From version 0.3.0 the agent finds GPUs on its own. Their use, VRAM, temperature,
and power are shown under **resources** in the overview of the node.

| GPU | System | How it is read |
| --- | --- | --- |
| NVIDIA | Linux, Windows | `nvidia-smi`, which comes with the driver |
| AMD | Linux | Files of the `amdgpu` driver in the kernel |

- Intel GPUs, and AMD GPUs on Windows, are not read. You can type the name and
  the memory yourself.
- A GPU that shares its memory with the processor, such as a DGX Spark or an
  integrated AMD GPU, shows no VRAM. Look at the memory use instead. An
  integrated AMD GPU shows no power either.
- In containers such as LXC, AMD GPUs are not read, because a container also sees
  GPUs of its host that it may not use. Install the agent on the host.
- If you install the NVIDIA driver after the agent, run
  `sudo dorack-agent install` once on Linux. The agent may only use NVIDIA
  devices on servers that have the driver.
- If an NVIDIA GPU shows no values on Linux, `journalctl -u dorack-agent` says why.

Reading a GPU all the time can keep the separate GPU of a laptop from going to
sleep. Turn it off on a laptop that runs on battery. An update keeps this
setting.

```bash
sudo dorack-agent install --gpu off   # to turn it on again: --gpu on
```

```powershell
# In PowerShell as administrator
& "$env:ProgramFiles\dorack-agent\dorack-agent.exe" install --gpu off
```

## List Docker containers

This works on Linux servers only. Select **Collect Docker container information**
before you copy the command, or turn it on later:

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
server, for example 22 for SSH, so that Dorack can tell a stopped agent from a
server that is down.

If you cloned a server, select **Reconnect** and run the new command on the
server that the node represents. The agent on the other server stops.

If the agent does not connect or stops reporting, check its log on the server. On
Linux:

```bash
systemctl status dorack-agent
journalctl -u dorack-agent -n 50
```

On Windows, use PowerShell. The same entries are in the **Application** log of
Event Viewer.

```powershell
Get-Service dorack-agent
Get-WinEvent -ProviderName dorack-agent -MaxEvents 50
```

If data arrives but the status of the node does not change, check that
`DORACK_HEALTH_ENABLED` is not set to `false`.

## Use Dorack behind a sign-in proxy

If a reverse proxy asks for a sign-in before it forwards requests (SSO, forward
authentication, or basic authentication), let requests to `/api/agent/` pass
without it. The agent cannot sign in through a browser.

Dorack authenticates these requests itself, with the one-time code or the
signature of the agent. Exclude only this path, including the trailing slash.
`/api/agents` belongs to the management API and must stay protected.

## Update or remove the agent

To update, run the installer without options. The connection and the settings
for Docker and GPUs are kept. If the new version does not start on Windows, the
previous one is restored.

```bash
# Linux
curl -fsSL https://github.com/sdin99/dorack/releases/download/agent-v0.2.0/install.sh | sudo sh
```

```powershell
# Windows, in PowerShell as administrator
& ([scriptblock]::Create((irm https://github.com/sdin99/dorack/releases/download/agent-v0.2.0/install.ps1)))
```

To remove the agent, its key, and its account:

```bash
# Linux
sudo dorack-agent uninstall
```

```powershell
# Windows, in PowerShell as administrator
& ([scriptblock]::Create((irm https://github.com/sdin99/dorack/releases/download/agent-v0.2.0/install.ps1))) -Uninstall
```

Then select **Disconnect** in the monitoring settings of the node. Otherwise
Dorack reports the signal as lost.

All agents are listed under **Settings → Operations → Agents**.
