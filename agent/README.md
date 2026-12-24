# dorack-agent

A small program for Linux hosts with systemd. Every five seconds it sends CPU,
memory and disk use to one Dorack server. At the start and every ten minutes it
adds the host name, operating system, kernel, addresses, and the versions of the
installed packages that Dorack knows, such as nginx, Redis and Docker. Ollama and
Magnitude are asked for their version at their usual ports on 127.0.0.1.
`dorack-agent show` prints all of it.

It only sends. It opens no port, runs as its own account without privileges, and
has no way to receive a command. Every report is signed with a key that is made
on the host and never leaves it.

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

Run `install.sh` without options to update a connected host; the list of
containers and the GPUs stay on or off as they were. Remove both services with
`dorack-agent uninstall`.
