# dorack-agent

A small program for Linux hosts with systemd. Every five seconds it sends CPU,
memory and disk use to one Dorack server. At the start and every ten minutes it
adds the host name, operating system, kernel and addresses. `dorack-agent show`
prints all of it.

It only sends. It opens no port, runs as its own account without privileges, and
has no way to receive a command. Every report is signed with a key that is made
on the host and never leaves it.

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

Run `install.sh` without options to update a connected host. Remove the agent
with `dorack-agent uninstall`.
