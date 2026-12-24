# Builds dorack-agent for every supported processor, with its install script.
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
RUN test -z "$(gofmt -l .)" && go vet ./... && go test ./...

ARG VERSION=dev
RUN set -eu; mkdir /dist; cp install.sh /dist/; \
    for arch in amd64 arm64 arm; do \
      GOOS=linux GOARCH=$arch GOARM=6 go build -trimpath -buildvcs=false \
        -ldflags "-s -w -X main.version=$VERSION" -o /dist/dorack-agent-linux-$arch .; \
      sum=$(sha256sum /dist/dorack-agent-linux-$arch | cut -d' ' -f1); \
      sed -i "s/@SHA256_$arch@/$sum/" /dist/install.sh; \
    done; \
    sed -i "s/@VERSION@/$VERSION/" /dist/install.sh; \
    ! grep -n '@[A-Z]' /dist/install.sh

# The programs contain these libraries, so their terms travel with them.
RUN set -eu; { \
      echo "Go standard library"; echo; cat "$(go env GOROOT)/LICENSE"; \
      go list -deps -f '{{with .Module}}{{if not .Main}}{{.Path}} {{.Version}} {{.Dir}}{{end}}{{end}}' . | sort -u | \
      while read -r path release dir; do printf '\n%s\n%s %s\n\n' "----" "$path" "$release"; cat "$dir"/LICENSE*; done; \
    } > /dist/THIRD-PARTY-LICENSES.txt

FROM scratch
COPY --from=build /dist /
USER 65534:65534
