# Dorack production image — one container, one port.
#
# The api serves both /api/* and the built web bundle (see server.ts, the
# DORACK_STATIC_DIR block). Self-hosters get a single image and a single
# port instead of a static-server sidecar plus reverse-proxy wiring; the
# only thing in front of it needs to be an ingress that terminates TLS.
#
#   docker build -t dorack .
#   docker run -p 3001:3001 --env-file api/.env -v ./runbooks:/runbooks dorack
#
# Dev does NOT use this image — `pnpm dev` runs Vite (:5173) + tsx api
# (:3001) with hot reload. See deploy/dev/ and the docs.

# ── build ────────────────────────────────────────────────────────────
# On the processor of whoever builds. What comes out is JavaScript, the same for
# every other one, and scripts/release-app.mjs compares it.
FROM --platform=$BUILDPLATFORM node:22.24.0-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS build
WORKDIR /src

RUN corepack enable

# Manifests first so `pnpm install` is cached independently of source
# edits — a code-only change skips the whole dependency step on rebuild.
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json ./
COPY api/package.json api/
COPY web/package.json web/
RUN pnpm install --frozen-lockfile

COPY . .
# Optional for local development. Release builds pin the corresponding source.
ARG DORACK_PUBLIC_SOURCE
ARG DORACK_VERSION
RUN node packaging/set-source.mjs
# api → api/dist (tsc), web → web/dist (vite). `pnpm build` runs both and
# typechecks on the way, so a type error fails the image build.
RUN pnpm build

# tsc emits .js only. The migration runner resolves ./migrations relative to
# its own file (db/migrate.ts), so the .sql files have to be placed next to
# the compiled output or the api crash-loops on first boot.
RUN cp -r api/src/db/migrations api/dist/db/migrations

# Self-contained prod node_modules for the api package alone.
#
# The versions are those of pnpm-lock.yaml. That takes injectWorkspacePackages
# in pnpm-workspace.yaml; with --legacy pnpm would do without it, and fill the
# image with whatever is newest on the day of the build.
#
# Each of these is load-bearing:
#   node-linker=hoisted  emits a flat, symlink-free node_modules. The default
#                  virtual store is a web of relative symlinks that does not
#                  survive being COPYed into another stage.
#   target inside /src   deploying to a path outside the workspace makes pnpm
#                  compute a bad relative bin path and fail with EACCES.
RUN pnpm --filter dorack-api --prod deploy \
      --config.node-linker=hoisted /src/.deploy

# ── runtime ──────────────────────────────────────────────────────────
# Same digest as the build stage — one base to track, one Renovate bump.
FROM node:22.24.0-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS runtime
WORKDIR /app
LABEL org.opencontainers.image.licenses="AGPL-3.0-only AND Apache-2.0"

# Dorack starts with `node` alone. The package managers that come with the
# base image would only bring the flaws of their own dependencies. Alpine is
# brought up to date here because the base image can be weeks older. The build
# cache keeps this layer, so change the date when the image scan asks for it.
RUN : 2026-12-25 && apk upgrade --no-cache \
    && rm -r /usr/local/lib/node_modules /opt/yarn-* \
    && rm /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg

# node:*-alpine ships a `node` user at uid 1000. Declared numerically, not by
# name: Kubernetes cannot resolve a username to check `runAsNonRoot`, so a
# `USER node` image is rejected with "non-numeric user, cannot verify user is
# non-root" before the container ever starts.
ENV NODE_ENV=production \
    PORT=3001 \
    DORACK_STATIC_DIR=./public \
    DORACK_RUNBOOKS_DIR=/runbooks

COPY --from=build --chown=node:node /src/.deploy/node_modules ./node_modules
COPY --from=build --chown=node:node /src/.deploy/package.json ./package.json
COPY --from=build --chown=node:node /src/api/dist ./dist
COPY --from=build --chown=node:node /src/web/dist ./public

# Include the core terms, the separate adapter terms and retained notices.
COPY --from=build --chown=node:node /src/LICENSE /src/LICENSING.md /src/TRADEMARKS.md ./
COPY --from=build --chown=node:node /src/LICENSES ./LICENSES
COPY --from=build --chown=node:node /src/api/src/distribution.json ./distribution.json

# The runbooks dir is a mount point in every real deployment; create it so
# the api can start even when nothing is mounted (empty dir → empty list).
RUN mkdir -p /runbooks && chown node:node /runbooks

USER 1000:1000
EXPOSE 3001

# No HEALTHCHECK here on purpose — Kubernetes probes the endpoint itself
# (see deploy/base/deployment.yaml) and a container-level healthcheck would
# just duplicate it with different semantics. For plain `docker run`, poll
# GET /api/health.
CMD ["node", "dist/server.js"]
