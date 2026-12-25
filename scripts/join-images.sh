#!/usr/bin/env bash
# Gives the images for x86-64 and ARM64 one common tag:
#
#   scripts/join-images.sh <name:tag> <digest of amd64> <digest of arm64>
#
# Prints `image=<name:tag>@<digest>` for the output of a workflow step.
set -euo pipefail

tag=$1 name=${1%:*} amd64=${2:?no digest for amd64} arm64=${3:?no digest for arm64}
docker buildx imagetools create --tag "$tag" "$name@$amd64" "$name@$arm64" >&2

found=$(docker buildx imagetools inspect "$tag" --format '{{range .Manifest.Manifests}}{{.Platform.OS}}/{{.Platform.Architecture}} {{end}}')
for platform in linux/amd64 linux/arm64; do
  [[ " $found" == *" $platform "* ]] || { echo "$tag has no image for $platform, only: $found" >&2; exit 1; }
done
echo "image=$tag@$(docker buildx imagetools inspect "$tag" --format '{{.Manifest.Digest}}')"
