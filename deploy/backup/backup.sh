#!/bin/sh
# Runs before Dorack starts. If another version ran before, it saves the database
# and the runbooks as that one left them, and keeps the last three.
#
# .dorack/running is written by Dorack once it runs: its version, and the host,
# port and name of its database. A line in it is only ever data here, because
# Dorack must not get to run anything in this container.
set -eu
umask 077

KEEP=3
BACKUPS=${BACKUPS:-/backups} RUNBOOKS=${RUNBOOKS:-/runbooks} NEXT=${NEXT:-/next/distribution.json}
state=$BACKUPS/.dorack

fail() {
  echo "backup: $1. The new version does not start without a backup" >&2
  exit 1
}

mkdir -p "$state"
# Dorack compares this with its server, and says on its page if it is too old.
pg_dump --version | sed 's/[^0-9]*\([0-9]*\).*/\1/' >"$state/pg_dump"

if [ ! -f "$state/running" ]; then
  echo "backup: no version has run with this volume yet, so there is nothing to back up"
  exit 0
fi
{ read -r was; read -r host; read -r port; read -r name; } <"$state/running" || fail "$state/running is not complete"
next=$(sed -n 's/^ *"version": "\([^"]*\)".*/\1/p' "$NEXT")
if [ "$was" = "$next" ]; then
  echo "backup: ${was:-the same version} starts again, so there is nothing to back up"
  exit 0
fi

last=$(ls "$BACKUPS" | grep '^20' | tail -n 1)
# Nothing has run since. The new version may have changed the database before it
# stopped, and another backup would push out the good one.
if [ -n "$last" ] && [ "$BACKUPS/$last" -nt "$state/running" ]; then
  echo "backup: $last was made after ${was:-the last version} ran"
  exit 0
fi

case $was in '' | *[!0-9A-Za-z._-]*) label=unknown ;; [0-9]*) label=v$was ;; *) label=$was ;; esac
export PGHOST="$host" PGPORT="$port" PGDATABASE="$name" PGUSER="$POSTGRES_USERNAME" PGPASSWORD="$POSTGRES_PASSWORD" PGCONNECT_TIMEOUT=5
tries=0
until pg_isready -q -t 3; do
  tries=$((tries + 1))
  [ $tries -lt "${TRIES:-30}" ] || fail "the database at $host does not answer"
  sleep 2
done

part=$BACKUPS/.part
rm -rf "$part"
mkdir "$part"
echo "backup: $was → $next"
# A volume may have a folder of its own at the top that nobody can read.
if ! pg_dump -Fc -f "$part/dorack.dump" || ! tar -C "$RUNBOOKS" --exclude ./lost+found -cf - . >"$part/runbooks.tar"; then
  rm -rf "$part"
  fail "it did not work"
fi
sync
made=$(date -u +%Y%m%d-%H%M%S)-$label
mv "$part" "$BACKUPS/$made"
# Newer than what is in it, also where the clock of the volume is another one.
touch "$BACKUPS/$made"
ls "$BACKUPS" | grep '^20' | sort -r | tail -n +$((KEEP + 1)) | while read -r old; do rm -rf "${BACKUPS:?}/$old"; done
echo "backup: saved in $made"
