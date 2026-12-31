# dorack-agent

A small program for Linux hosts with systemd, and for Windows. Every five seconds
it sends CPU, memory and disk use, and the speed of the network and the disks, to
one Dorack server. Once a minute it adds [every disk](#disks), and at the start and
every ten minutes the host name, operating system, kernel, addresses, and the versions of the
installed packages that Dorack knows, such as nginx, Redis and Docker. Ollama and
Magnitude are asked for their version at their usual ports on 127.0.0.1.
`dorack-agent show` prints all of it.

It opens no port, runs as its own account without privileges, and runs no
command for anybody. If somebody on the host allows it, an answer to a report may
name a newer release to [update to](#updates). Every report is signed with a key that is made
on the host and never leaves it.

## Disks

Every file system that lies on a disk of this host is found and reported: path,
volume name, size and use. Network drives, USB sticks, read-only file systems and
what containers use internally are left out. A disk that does not answer is not
asked again until it does, so it holds nothing else up.

The service cannot look into `/home` (`ProtectHome=yes`). Where that is a partition
of its own, the agent says that it cannot tell how full it is, until somebody on
the host allows it:

```sh
sudo dorack-agent home on   # or: home off
```

The service then sees `/home` as read-only. The agent opens no file there, but its
account could read what everybody on the host may read.

## Processes

With `--processes` at the installation, or `dorack-agent processes on` later, the
eight busiest programs are sent once a minute: their names, services and what they
use. Command lines, users and paths are never read. Where `/proc` is mounted with
`hidepid`, the agent says so and sends none.

## GPUs

NVIDIA cards are read with the `nvidia-smi` of their driver, which keeps running
next to the agent. AMD cards are read from the files of the kernel's driver, on
Linux only. Where the installation finds an NVIDIA driver, the service may use the
NVIDIA devices; elsewhere it sees no devices at all. `--gpu off` at the
installation, or later with `dorack-agent install --gpu off`, leaves GPUs out.

## Docker containers

The list of containers is off until you ask for it, with `--docker` at the
installation or later:

```sh
sudo dorack-agent docker on   # or: docker off
```

Whoever can reach the Docker socket can control the whole host, so the agent
itself never gets that right. A second service, `dorack-agent-docker`, runs as
root without capabilities and without a network. It only asks Docker for its
version, its containers and the names of their images. The names, images, states
and version labels go to a file that the agent reads. Environment variables, commands and mounts
are left out.

## Updates

With `--updates`, or `dorack-agent updates on` later, Dorack can have the agent
updated. It takes a connection over https, or one that stays on the host.

An answer of Dorack holds nothing but a version number. What is installed is
decided by one line that is signed with a key of Dorack's developers. It names the
version and a checksum for each system and processor. The public keys are part of
the program (`releaseKeys` in [release.go](release.go)). So neither a compromised
Dorack nor a compromised agent can install something else, or go back to an older
release.

| | Linux | Windows |
| --- | --- | --- |
| Downloads | the agent, without privileges | the updater |
| Installs | `dorack-agent-update`, root without a network | `dorack-agent-update`, LocalSystem |
| Starts it | a socket that only the agent's account can open | the agent may start that service, and nothing else |

The updater swaps the program, restarts the agent and waits for a report that
Dorack accepts. If the new one does not stay up or never gets through, it puts the
old one back, and that release is refused for a day. An update that was
interrupted is finished at the next start. All of it is in the system log.

A release that changes the services themselves has to be installed with
`install.sh` or `install.ps1`. Say so in its notes.

### Dorack itself

On Linux, an agent next to a Dorack that was installed with Docker Compose can
update that as well, once somebody on the host allows it:

```sh
sudo dorack-agent dorack on   # or: dorack off
```

It works like the updates above. The answer of Dorack holds a version number, and
one signed line in the release decides. That line names the version and the checksum
of its `update.sh`, which in turn names the image by its digest. The agent
downloads both files without privileges. `dorack-agent-update-dorack` checks them
again and runs the script in the folder that was found at `dorack on`: root, with
the Docker socket and that folder, without a network, and only while there is
something to do. An answer never names a folder, an address or a command.

An installation is recognized by the number that PostgreSQL gave its data, so
Dorack only offers the button where the agent sits next to that very Dorack.
[scripts/release-app.mjs](../scripts/release-app.mjs) signs the releases of Dorack.

## Release

The signing key stays on the developer's computer, protected by a passphrase, and
its public half is in `releaseKeys`.

```sh
node scripts/release-agent.mjs key <file>            # once
node scripts/release-agent.mjs sign <version> <file> # once there is a draft
```

Pushing the tag `agent-v<version>` builds and tests a release on GitHub and leaves
it as a draft. `sign` takes the files of that draft, builds the same version here
from a tag that is part of the current branch, and signs and publishes only if both
are the same byte for byte. A published release cannot be changed any more.

## Build

Docker is all that is needed. The unit tests run on the way.

```sh
docker build --build-arg VERSION=0.1.0 --output dist agent
```

`dist` then holds the programs for amd64, arm64 and 32-bit arm, the terms of the
libraries inside them, and an `install.sh` that accepts exactly these programs.
Distribute them together with the repository's [LICENSE](../LICENSE).

## Try a build before it is released

Serve `dist` from any web server that the host can reach. Create a code for the
node in Dorack, then run this as root on the host:

```sh
export DORACK_AGENT_FROM=http://192.0.2.10:8080
curl -fsSL "$DORACK_AGENT_FROM/install.sh" | sh -s -- --url https://dorack.example.com --code XXXX-XXXX-XXXX
```

[scripts/test-agent-install.mjs](../scripts/test-agent-install.mjs) goes through
all of this on a throwaway machine: a refused code, a damaged download, the
installation, Docker, an update and the removal.
[scripts/test-agent-update.mjs](../scripts/test-agent-update.mjs) does the same for
updates from Dorack, including forged releases, ones that do not work and a power
cut, and [scripts/test-agent-dorack.mjs](../scripts/test-agent-dorack.mjs) for
updates of Dorack itself.

Run `install.sh` without options to update a connected host; what is collected and
allowed stays as it was. Remove all services with `dorack-agent uninstall`.
