# Builds dorack-agent for every supported system, with its install scripts.
#
#   docker build --build-arg VERSION=0.1.0 --output dist agent
#
# Nothing here runs as a container: the result is a folder of files to release.
FROM --platform=$BUILDPLATFORM golang:1.27.5-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS build
WORKDIR /src
ENV CGO_ENABLED=0 GOTOOLCHAIN=local GOFLAGS=-mod=readonly

COPY go.mod go.sum ./
RUN go mod download && go mod verify

COPY . .
# The tests for Windows run on Windows, see .github/workflows/agent.yml.
RUN test -z "$(gofmt -l .)" && go vet ./... && GOOS=windows go vet ./... && go test ./...

ARG VERSION=dev
# A build to try updates with has a key and a place of its own, see
# scripts/test-agent-update.mjs. A release never sets these.
ARG RELEASE_KEYS=
ARG RELEASES=
RUN set -eu; mkdir /dist; cp install.sh install.ps1 /dist/; \
    set="-s -w -X main.version=$VERSION${RELEASE_KEYS:+ -X main.releaseKeys=$RELEASE_KEYS}${RELEASES:+ -X main.releases=$RELEASES}"; \
    for arch in amd64 arm64 arm; do \
      GOOS=linux GOARCH=$arch GOARM=6 go build -trimpath -buildvcs=false \
        -ldflags "$set" -o /dist/dorack-agent-linux-$arch .; \
      sum=$(sha256sum /dist/dorack-agent-linux-$arch | cut -d' ' -f1); \
      sed -i "s/@SHA256_$arch@/$sum/" /dist/install.sh; \
    done; \
    GOOS=windows GOARCH=amd64 go build -trimpath -buildvcs=false \
      -ldflags "$set" -o /dist/dorack-agent-windows-amd64.exe .; \
    sum=$(sha256sum /dist/dorack-agent-windows-amd64.exe | cut -d' ' -f1); \
    sed -i "s/@SHA256_windows_amd64@/$sum/" /dist/install.ps1; \
    sed -i "s/@VERSION@/$VERSION/" /dist/install.sh /dist/install.ps1; \
    ! grep -n '@[A-Z]' /dist/install.sh /dist/install.ps1

# The programs contain these libraries, so their terms travel with them.
RUN set -eu; { \
      echo "Go standard library"; echo; cat "$(go env GOROOT)/LICENSE"; \
      for os in linux windows; do \
        GOOS=$os go list -deps -f '{{with .Module}}{{if not .Main}}{{.Path}} {{.Version}} {{.Dir}}{{end}}{{end}}' .; \
      done | sort -u | \
      while read -r path release dir; do printf '\n%s\n%s %s\n\n' "----" "$path" "$release"; cat "$dir"/LICENSE*; done; \
    } > /dist/THIRD-PARTY-LICENSES.txt

FROM scratch
COPY --from=build /dist /
USER 65534:65534
