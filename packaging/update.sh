#!/bin/sh
# Updates Dorack to @VERSION@. Run it in the folder that contains compose.yaml:
#
#   curl -fsSLO https://github.com/sdin99/dorack/releases/download/v@VERSION@/update.sh
#   sh update.sh
#
# It gets the new version, backs up, and starts the new version. If that does
# not work, it puts the version and the data from before back.
#
# Ends with 0 when @VERSION@ runs, 3 when the version from before was put back, 4
# when even that did not work, and with any other number when nothing was changed:
# 5 compose.yaml was changed by hand, 6 the download failed, 7 the disk is too
# full, 8 PostgreSQL needs steps of its own, 1 anything else.
set -eu
umask 077

VERSION=@VERSION@
GUIDE=https://dorack.dev/docs/backup/
# What compose.yaml was in every release so far, without the image it names.
# Another one was changed by hand, and an update would lose that.
KNOWN="478e2da32abecbc4b6bd32720bb4b0f35148bdbd1f2afd6dec03241963a853c0
2ec7cd668e69fc9b573004c8579a97e778bd0d87e0cfb04e262389d22f79a950
0d124e0f79dbccca270b8ead28da4106c5ddf228ed1971d8b5fcadd193515044"

STATE=backups/.updating # how far it is, in case the power goes out
KEEP=3                  # backups
WAIT=${DORACK_UPDATE_WAIT:-300}
# Only finish an update that was interrupted. The agent does that after a start.
FINISH=${DORACK_UPDATE_FINISH:-}

# Whoever started this may have closed the terminal. That must not stop it.
say() { echo "$1" 2>/dev/null || :; }
fail() {
  echo "update: $1" >&2 2>/dev/null || :
  exit "${2:-1}"
}

# The compose.yaml of this release.
new_file() {
  cat <<'END OF COMPOSE.YAML'
@COMPOSE@
END OF COMPOSE.YAML
}

sum() { if command -v sha256sum >/dev/null; then sha256sum; else shasum -a 256; fi | cut -c1-64; }
plain() { sed 's|^  image: ghcr\.io/sdin99/dorack[:@].*|  image: @|' "$1"; }
version_in() { sed -n 's|^  image: ghcr\.io/sdin99/dorack:\([0-9.]*\)@sha256:[0-9a-f]\{64\}$|\1|p' "$1"; }
postgres_in() { sed -n 's|^ *image: postgres:\([0-9]*\)\..*|\1|p' "$1"; }
images_in() { sed -n 's|^ *image: ||p' "$1"; }
newer() { [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1)" = "$1" ]; }
dorack() { docker compose ps -aq dorack | head -n 1; }
about() { docker inspect --format "$1" "$(dorack)" 2>/dev/null; }
# As root this would leave files that the owner of the folder cannot remove.
hand_over() { [ "$(id -u)" != 0 ] || chown -R "$(ls -nd . | awk '{ print $3 ":" $4 }')" "$@"; }
# Written to the disk at once: this is all that is known after a power cut.
note() { echo "$*" >$STATE.next && mv -f $STATE.next $STATE && hand_over $STATE && sync; }
# What a container says is only taken as a number if it is one. In a calculation
# a shell would run what else is in there.
number() { case $1 in '' | *[!0-9]* | 0?* | ???????????????*) return 1 ;; esac; }

# A registry does not always answer the first time.
get() {
  for pause in 2 5; do
    docker pull -q "$1" >/dev/null 2>>"$log" && return 0
    sleep $pause
  done
  docker pull -q "$1" >/dev/null
}

# In one step, so that there always is a whole file, with the rights it had.
replace_file() {
  cp -p compose.yaml .compose.yaml.next && cat "$1" >.compose.yaml.next && mv -f .compose.yaml.next compose.yaml && sync
}

# Starts what compose.yaml names and waits until it answers. Changing a large
# database can take minutes. Ending again and again does not get better.
works() {
  docker compose up -d >>"$log" 2>&1 || return 1
  end=$(($(date +%s) + WAIT))
  while [ "$(date +%s)" -lt "$end" ]; do
    state=$(about '{{.State.Health.Status}} {{.RestartCount}}') || state="unknown 0"
    case $state in healthy*) return 0 ;; esac
    [ "${state##* }" -lt 5 ] || return 1
    sleep 1
  done
  return 1
}

back_up() {
  docker compose stop dorack >>"$log" 2>&1 &&
    docker compose exec -T postgres pg_dump -U dorack -Fc dorack >"$1/dorack.dump" 2>>"$log" &&
    docker cp "$(dorack):/runbooks/." - >"$1/runbooks.tar" 2>>"$log" &&
    cp compose.yaml "$1/compose.yaml" && hand_over "$1" && sync
}

# The steps of the guide, with the files of the backup.
restore() {
  [ -s "$1/dorack.dump" ] && [ -s "$1/runbooks.tar" ] &&
    docker compose stop dorack && replace_file "$1/compose.yaml" &&
    docker compose up -d --wait postgres &&
    docker compose exec -T postgres dropdb -U dorack --if-exists --force dorack &&
    docker compose exec -T postgres createdb -U dorack dorack &&
    docker compose exec -T postgres pg_restore -U dorack -d dorack <"$1/dorack.dump" &&
    docker compose run --rm -T --no-deps dorack sh -c 'find /runbooks -mindepth 1 -delete; tar -C /runbooks -xf -' <"$1/runbooks.tar"
}

lost() {
  cat "$log" >>"$1/update.log" 2>/dev/null && hand_over "$1" || :
  fail "the version from before could not be put back. The backup is in $1. To restore it by hand: $GUIDE#restore
Details: $1/update.log" 4
}

put_back() {
  note returning "$1"
  if ! restore "$1" >>"$log" 2>&1; then
    # From here on it is up to somebody, and what they do must not be undone.
    # Unless it was only Docker that went away, as when the server shuts down.
    ! docker info >/dev/null 2>&1 || note failed "$1"
    lost "$1"
  fi
  note returned "$1"
  works || lost "$1"
  rm -f $STATE
}

# Goes on with that after an interruption. Dorack is stopped meanwhile. If it runs,
# somebody put it back by hand, perhaps weeks ago, and the backup is older than
# what is there now. It is only replaced by it if it is the version that failed.
go_on_putting_back() {
  image=$(about '{{if .State.Running}}{{.Config.Image}}{{end}}') || image=
  if [ -z "$image" ]; then
    put_back "$1"
  elif works; then
    rm -f $STATE
  elif [ "$image" = "$(sed -n 's|^  image: ||p' "$1/compose.yaml" 2>/dev/null)" ]; then
    lost "$1"
  else
    put_back "$1"
  fi
}

# The newest ones stay. Their images do too, to go back to them.
clear_old() {
  for old in $(ls -d backups/[0-9]*-v[0-9]*/ 2>/dev/null | sort -r | tail -n +$((KEEP + 1))); do
    image=$(sed -n 's|^  image: \(ghcr\.io/sdin99/dorack:.*\)|\1|p' "$old/compose.yaml" 2>/dev/null) || image=
    rm -rf "$old"
    [ -z "$image" ] || docker image rm "$image" >/dev/null 2>&1 || :
  done
}

# start <backup folder>: the backup is there and compose.yaml is the new one.
start() {
  say "[3/4] Starting $(version_in compose.yaml)"
  if works; then
    say "[4/4] $(version_in compose.yaml) works"
    rm -f $STATE
    clear_old
    return 0
  fi
  { tail -n 20 "$log"; docker compose logs --no-color --tail 200 dorack; } >"$1/dorack.log" 2>&1 || :
  hand_over "$1"
  say "[4/4] $(version_in compose.yaml) does not start. Putting $(version_in "$1/compose.yaml") back"
  put_back "$1"
  fail "nothing was lost, and $(version_in compose.yaml) runs again. What the new version said: $1/dorack.log" 3
}

main() {
  case $VERSION in *[!0-9.]* | '') fail "download this file from a release: https://github.com/sdin99/dorack/releases" ;; esac
  docker compose version >/dev/null 2>&1 || fail "Docker Compose v2 is missing on this server"
  docker info >/dev/null 2>&1 || fail "Docker does not answer. Run this as root, or as a user who may use Docker"
  [ -f compose.yaml ] || fail "there is no compose.yaml here. Run this in the folder where Dorack is installed"
  [ -n "$(dorack)" ] || fail "Dorack was not started from this folder. Run this where it was installed"
  from=$(about '{{index .Config.Labels "com.docker.compose.project.working_dir"}}')
  [ "$from" -ef . ] || fail "Dorack was started from $from, not from this folder. If you use Portainer, update the stack there: $GUIDE#update"

  mkdir -p backups
  hand_over backups
  if command -v flock >/dev/null; then
    exec 9>backups/.lock
    flock -n 9 || fail "another update is running"
  fi
  trap '' HUP INT TERM
  log=$(mktemp) && new=$(mktemp) || fail "no temporary file could be made"
  trap 'rm -f "$new" "$log" .compose.yaml.next' EXIT
  new_file >"$new"

  step=
  if [ -s $STATE ]; then
    say "The last update was interrupted. Finishing it first"
    read -r step folder <$STATE || :
    case $folder in
      */*/*) folder= ;;
      backups/[0-9]*-v[0-9]*) ;;
      *) folder= ;;
    esac
    [ -n "$folder" ] || fail "$STATE does not name a backup. If Dorack works, delete that file and run this again"
    case $step in
      replaced) start "$folder" ;;
      returning) go_on_putting_back "$folder" ;;
      returned) works && rm -f $STATE || lost "$folder" ;;
      failed) [ "$(about '{{.State.Running}}')" = true ] && works && rm -f $STATE || lost "$folder" ;;
      # The backup is not complete, and nothing else happened.
      *) works && rm -rf "$folder" $STATE || fail "Dorack does not start. See: docker compose logs dorack" ;;
    esac
  fi

  if [ -n "$FINISH" ]; then
    [ "$(about '{{.State.Running}}')" = true ] || works || fail "Dorack does not start. See: docker compose logs dorack"
    [ "$(version_in compose.yaml)" != "$VERSION" ] || exit 0
    case $step in return* | failed) exit 3 ;; esac
    fail "the update was interrupted. Nothing was changed"
  fi

  now=$(version_in compose.yaml) image=$(about '{{.Config.Image}}')
  runs=$(echo "  image: $image" | version_in -)
  [ -n "$now" ] || fail "compose.yaml is not the one of a release. This script cannot update it"
  [ -n "$runs" ] || fail "Dorack runs from $image, which is not the image of a release. This script cannot update it"
  [ "$now" = "$runs" ] || fail "compose.yaml names $now, but $runs runs. Put the compose.yaml of $runs back first:
  curl -fsSLO https://github.com/sdin99/dorack/releases/download/v$runs/compose.yaml"
  if [ "$now" = "$VERSION" ]; then
    say "Dorack $VERSION is installed already."
    exit 0
  fi
  newer "$VERSION" "$now" || fail "$now is newer than $VERSION. To go back: $GUIDE#go-back-to-the-previous-version"
  case $KNOWN in *"$(plain compose.yaml | sum)"*) ;; *) fail "compose.yaml was changed by hand, and an update replaces it. Move your changes to compose.override.yaml. Then get the original and run this again:
  curl -fsSLO https://github.com/sdin99/dorack/releases/download/v$now/compose.yaml" 5 ;; esac
  files=$(about '{{index .Config.Labels "com.docker.compose.project.config_files"}}')
  more=$(echo "$files" | tr ',' '\n' | sed -E 's|.*[/\\]||; /^(docker-)?compose(\.override)?\.ya?ml$/d')
  [ -z "$more" ] || [ -n "${COMPOSE_FILE:-}" ] || grep -qs '^COMPOSE_FILE=' .env || fail "Dorack was started with more files than this would use. Name them in .env and run this again:
  COMPOSE_FILE=$(echo "$files" | tr ',' ':')"
  [ "$(postgres_in compose.yaml)" = "$(postgres_in "$new")" ] || fail "$VERSION needs a new major version of PostgreSQL. Follow the guide: $GUIDE#update" 8

  say "Dorack $now → $VERSION"
  say "[1/4] Getting $VERSION"
  for image in $(images_in "$new" | sort -u); do
    docker image inspect "$image" >/dev/null 2>&1 || get "$image" || fail "the new version could not be downloaded. Nothing was changed" 6
  done
  docker compose up -d --wait postgres >>"$log" 2>&1 || fail "the database does not start. Nothing was changed. See: docker compose logs postgres"
  # The backup, and room to put it back.
  need=$(docker compose exec -T postgres psql -U dorack -d dorack -Atc "SELECT pg_database_size('dorack') / 512 + 200000") && number "$need" || fail "the database does not answer. Nothing was changed"
  books=$(docker compose exec -T dorack du -sk /runbooks 2>/dev/null | cut -f1) && number "$books" || books=0
  need=$((need + books * 2))
  free=$(df -Pk . | awk 'NR == 2 { print $4 }')
  [ "$free" -gt "$need" ] || fail "the disk has $((free / 1024)) MB left, and the update needs $((need / 1024)) MB. Nothing was changed" 7

  folder=backups/$(date +%Y%m%d-%H%M%S)-v$now
  say "[2/4] Backing up to $folder"
  mkdir "$folder"
  note stopped "$folder"
  if ! { back_up "$folder" && note replaced "$folder" && replace_file "$new"; }; then
    # compose.yaml is still the one from before.
    rm -rf "$folder"
    note stopped "$folder" || rm -f $STATE
    say "$(tail -n 5 "$log")"
    works || fail "the backup failed, and Dorack does not start again. See: docker compose logs dorack"
    rm -f $STATE
    fail "the backup failed. Nothing was changed, and $now runs again"
  fi
  start "$folder"
  say "The backup of $now is in $folder."
}

main "$@"
