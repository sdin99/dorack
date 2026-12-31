---
title: Agent
description: Install dorack-agent on a Linux or Windows server to report its state, installed versions, and Docker containers.
---

`dorack-agent` is a small service for Linux and Windows servers. It collects the
state of the server and sends it to Dorack every 5 seconds. It opens no port and
does not run commands from Dorack. If you allow it, it accepts one kind of
request: to [update itself](#update-from-dorack) to an official release.

Use it for Linux hosts, VMs, and containers that run systemd, such as LXC
containers, and for Windows computers that are always on. For anything else, use
a TCP or HTTP check.

## What it sends

| Data | When |
| --- | --- |
| CPU and memory use, use of the system disk, uptime | Every 5 seconds |
| Every [disk](#disks) of the server: path, volume name, size, and use | Once a minute |
| Network and disk speed, and on Linux how many processes were ended for lack of memory | Every 5 seconds. No disk speed in containers such as LXC |
| [GPU](#gpus): name, use, VRAM, temperature, and power | Every 5 seconds, on servers that have one |
| Server name, operating system, kernel, CPU type and count, kind of virtualization, IP and MAC addresses, versions of installed programs that Dorack knows | At startup, then every 10 minutes |
| Docker containers on Linux: name, image, state, and version labels | Only after you turn it on |
| The 8 busiest [processes](#processes): name, service, CPU and memory use | Once a minute, only after you turn it on |
| A last signal that the server is shutting down or the agent is being stopped | When either happens in the normal way |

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

An AI app can also get the install command, if you allow it. See
[Node permissions](/docs/ai/#node-permissions).

For a new server, keep **Connect an agent after adding** selected when you add
the node. The install command then opens right away, so continue with step 3.

1. Open the node in Dorack, select the **Monitoring** tab, and open the first
   check.
2. Turn on **Enable check** and keep **Agent** as the check method.
3. Select the **Operating system** of the target server.
4. Check **Dorack server URL**. The target server must be able to reach this
   address. A local address such as `http://localhost:18301` works only if you
   install the agent on the server that runs Dorack.
5. Choose what the agent may do. Your choice is visible in the command, and after
   the installation it can only be changed on the server.
   - **Collect Docker container information** (Linux): see
     [List Docker containers](#list-docker-containers).
   - **Collect process information**: off for Windows at first, because that may
     be a personal computer.
   - **Allow updates from Dorack**: available if the Dorack server URL starts
     with `https://`.
6. Select **Copy command** and run the command on the server within 15 minutes.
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

## Disks

From version 0.5.0, the agent finds every disk of the server on its own and
reports all of them. A disk that you attach or remove shows up within a minute.
Older versions only report the root (`/`) file system on Linux, or the drive that
Windows is installed on.

- **Linux:** the root, `/boot`, and every partition or disk mounted elsewhere,
  including LVM, RAID, and ZFS.
- **Windows:** drives with a letter, and drives mounted in a folder.
- **Left out:** network drives such as NFS and SMB, USB sticks, CDs, read-only
  file systems, EFI and recovery partitions, file systems that Docker and
  Kubernetes use internally, and virtual drives such as Google Drive.

Only paths, volume names, and sizes are sent. The agent does not read the names or
the contents of files. It reports up to 32 disks for each server.

If the size of a disk is not known, Dorack shows why.

| Shown | Meaning |
| --- | --- |
| Not collected because of a security setting | `/home` is a partition of its own. You can [turn it on](#collecting-home). |
| No permission | The permissions of a parent folder keep the agent out of that path. |
| Not responding | The disk does not answer within 2 seconds. It may be broken, or on Windows locked by BitLocker. |
| Restart the agent to see it | In a container such as LXC, the path was mounted after the agent started. |
| Not seen since | The disk was removed or unmounted. It stays in the list for 7 days. |

To restart the agent, run `sudo systemctl restart dorack-agent` on the server.

### Collecting /home

`/home` holds personal files, so the agent is installed without a view of that
folder. If `/home` is a partition of its own, its use is therefore unknown too. To
collect it, run this on the server.

```bash
sudo dorack-agent home on
```

The agent can now see `/home` as read-only. It opens no files there, but its
account could read those that every user of the server may read. `sudo dorack-agent
home off` undoes this.

## Processes

Once a minute the agent records the 8 processes that use the most CPU or memory,
so that you can find out later what kept a server busy. Processes with the same
name count as one.

- **Collected:** the name of the process, its service, how many there are, and
  their CPU and memory use
- **Not collected:** command lines and arguments, environment variables, users,
  and file paths. A command line may contain a password. For a service such as
  `postgresql@customer`, only the part before the `@` is sent.
- **Retention:** Process names expire 7 days after collection, including in events and reports.
- **AI access:** An [AI connection](/docs/ai/) can read these names only for selected servers
  when you grant it the **Process names** permission.

Copies you save in a runbook or send to Git remain there. After installation, you can turn
collection on or off on the server.

```bash
sudo dorack-agent processes on   # or: processes off
```

```powershell
# In PowerShell as administrator
& "$env:ProgramFiles\dorack-agent\dorack-agent.exe" processes on
```

If the node says **This server does not disclose its processes**, the server
mounts `/proc` with the `hidepid` option. The agent respects that.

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

The containers appear on the node's overview. Select **Add to topology** to create a
node for one of them. You can also pick one from the list when you add a node
below that server. Its state comes from the agent on the parent node.

## When reports stop

| State | Meaning | Alert |
| --- | --- | --- |
| Signal late | No data for 15 seconds | No |
| Signal lost | No data for 1 minute. You can set 30 seconds or 3 minutes. | Yes |
| Server said it was shutting down | The server sent a signal while it shut down in the normal way, and no data since | Yes |
| Agent said it was being stopped | The agent service was stopped on the server, and no data since | Yes |
| Only the agent stopped | No data, but the server check port answers | No |
| Two servers report as the same agent | A server with an agent was cloned | No |

**Server check port** is optional. Set it to a port that is always open on the
server, for example 22 for SSH, so that Dorack can tell a stopped agent from a
server that is down. If this port answers, the server counts as running, whatever
its last signal said.

A last signal only changes the words of the alert. The alert is sent all the
same, so an intruder cannot use the signal to keep you from noticing. For planned
work, use [maintenance mode](/docs/monitoring/#maintenance-mode).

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

### Update from Dorack

From version 0.4.0, agents can be updated under **Settings → Operations →
Agents**. This needs:

- a server that was installed with **Allow updates from Dorack**
- a connection to Dorack over `https://`. Over http, others on the network could
  forge the request.
- an account with [two-factor authentication](/docs/sign-in/)

1. Select **Update all**, or **Update** beside one server.
2. Check the list of servers and enter the 6-digit code from your authenticator
   app. Recovery codes do not work here. Five wrong codes sign you out.
3. One server goes first. The next one follows when data arrives from the new
   version. It continues if you close the window.

If the new version does not start, or no data arrives from it, the server puts
the previous version back and the other servers are left alone. A version that
failed is not installed again for 24 hours. The monitoring settings of the node
show when the agent was updated and by whom, and the system log of the server has
an entry too.

All that Dorack sends is a version number. The server downloads the release from
GitHub itself and installs it only if it carries the signature of the key for
agent releases. Even a compromised Dorack cannot make it install another program
or an older version. Root or system access goes to `dorack-agent-update`, a
separate service that runs only during an update. The agent itself keeps running
without privileges.

Only somebody on the server can change whether this is allowed:

```bash
sudo dorack-agent updates off   # to allow it again: updates on
```

```powershell
# In PowerShell as administrator
& "$env:ProgramFiles\dorack-agent\dorack-agent.exe" updates off
```

### Update on the server

Agents up to 0.3.0 have to be updated on the server once. The same goes for a
release that changes the services of the agent; its release notes say so. The
installer keeps the connection and what is collected. To turn on something new,
add its option to the end. **Show command** in the list of agents gives you the
command for a server.

```bash
# Linux
curl -fsSL https://github.com/sdin99/dorack/releases/download/agent-v0.6.0/install.sh | sudo sh -s -- --processes --updates
```

```powershell
# Windows, in PowerShell as administrator
& ([scriptblock]::Create((irm https://github.com/sdin99/dorack/releases/download/agent-v0.6.0/install.ps1))) -Updates
```

### Remove

To remove the agent, its key, and its account:

```bash
# Linux
sudo dorack-agent uninstall
```

```powershell
# Windows, in PowerShell as administrator
& ([scriptblock]::Create((irm https://github.com/sdin99/dorack/releases/download/agent-v0.6.0/install.ps1))) -Uninstall
```

Then select **Disconnect** in the monitoring settings of the node. Otherwise
Dorack reports the signal as lost.

All agents are listed under **Settings → Operations → Agents**.

## Update Dorack from its page

From version 0.6.0, the agent can update Dorack itself when you select a button
on the page. This needs:

- Dorack [installed with Docker Compose](/docs/compose/). It does not work with
  Portainer or Kubernetes.
- an agent on the same Linux server as Dorack
- an agent that is connected to Dorack over `https://`, or at an address on the
  same server (`http://127.0.0.1:18301`)
- an administrator with [two-factor authentication](/docs/sign-in/)

Allow it on the server where Dorack runs:

```bash
sudo dorack-agent dorack on   # to stop allowing it: dorack off
```

If there is more than one Dorack on the server, add the folder with its
`compose.yaml` to the end of the command.

The files in that folder decide what Docker starts, and Docker can do everything
that root can. Allow it only if everybody who can change files there may manage
the whole server. The command tells you if another user can.

From then on, to update to a new version:

1. Select **Check now** under **Settings → Notifications → New versions**. The
   same window opens from **News** at the bell.
2. Enter the 6-digit code from your authenticator app and select **Update**.
3. The page reconnects when the new version has started. Select **Reload** to
   open the new page.

The agent runs the [update script](/docs/backup/#update), so what is backed up
and how to go back are the same as when you run it yourself. If the new version
does not start, the previous version and its data are put back, and that version
is not installed again for 24 hours. The page shows the reason. The details are
in the log of the server:

```bash
sudo journalctl -u "dorack-agent*" -n 50
```

All that Dorack sends to the agent is a version number. The agent downloads the
update script from GitHub and checks that it carries the signature of the key
for releases. A separate service that runs only during an update,
`dorack-agent-update-dorack`, checks the signature again and runs the script as
root. It has no network of its own; Docker downloads the new image. For a release
without a signature, Dorack shows the command instead of the button.
