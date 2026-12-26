#!/bin/sh
# Installs dorack-agent on a Linux host with systemd. Dorack shows the whole
# command, with its own address and a code that works once:
#
#   curl -fsSL <this file> | sudo sh -s -- --url https://dorack.example.com --code XXXX-XXXX-XXXX
#
# Add --docker to list the Docker containers of this host too, --processes for
# the programs that use it the most, and --updates to let Dorack update the
# agent to newer official releases.
# Run it without --url and --code to update an agent that is already connected.
set -eu

# Filled in by the release build, so this file vouches for the program it gets.
VERSION=@VERSION@
SHA256_amd64=@SHA256_amd64@
SHA256_arm64=@SHA256_arm64@
SHA256_arm=@SHA256_arm@
FROM=${DORACK_AGENT_FROM:-https://github.com/sdin99/dorack/releases/download/agent-v$VERSION}

fail() {
  echo "dorack-agent: $1" >&2
  exit 1
}

main() {
  [ "$(uname -s)" = Linux ] || fail "only Linux is supported"
  [ "$(id -u)" = 0 ] || fail "run this as root, for example with sudo"
  [ -d /run/systemd/system ] || fail "this host does not run systemd, which the agent needs"
  case $(uname -m) in
    x86_64 | amd64) arch=amd64 sum=$SHA256_amd64 ;;
    aarch64 | arm64) arch=arm64 sum=$SHA256_arm64 ;;
    armv6l | armv7l | armv8l) arch=arm sum=$SHA256_arm ;;
    *) fail "$(uname -m) is not supported" ;;
  esac

  # Next to its final place: /tmp may not allow programs to run.
  mkdir -p /usr/local/bin
  new=$(mktemp /usr/local/bin/.dorack-agent.XXXXXX)
  trap 'rm -f "$new"' EXIT
  trap 'exit 1' HUP INT TERM
  if command -v curl >/dev/null; then
    curl -fsSL -o "$new" "$FROM/dorack-agent-linux-$arch" || fail "the download failed"
  else
    wget -qO "$new" "$FROM/dorack-agent-linux-$arch" || fail "the download failed"
  fi
  echo "$sum  $new" | sha256sum -c - >/dev/null 2>&1 || fail "the download is damaged or not the expected file; nothing was installed"
  chmod 755 "$new"
  "$new" install "$@" </dev/null
}

# Last, so half a download does nothing.
main "$@"
