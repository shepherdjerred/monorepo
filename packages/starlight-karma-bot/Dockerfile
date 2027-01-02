# syntax=docker/dockerfile:1-labs@sha256:36366b12c1dffb228bb25e9feffb73707b93388f084f4927d2b7686dba29e76a
# starlight-karma-bot image. Build context is the REPO ROOT (single Bun
# workspace, one root bun.lock, isolated linker). Built via `bun run docker:build`
# in this package (which passes `-f Dockerfile ../..`).
#
# Multi-stage: deps does a full (dev-inclusive) install to feed the in-image
# prisma generate; prod-deps installs the production-only closure; runtime
# COPYs the prod tree, the scoped source closure, and the generated Prisma
# client — it never runs `bun install`. Dev dependencies and the rest of the
# monorepo source never reach the final image, and the source layer only
# invalidates when this package changes — not on every repo commit.
FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS base
WORKDIR /app

# ── manifests: the install closure's manifests and projected lockfile ───────
# Every manifest, bun.lock and patch reaches this cheap stage; installs copy only
# its output (the closure's manifests plus root package.json, bun.lock and
# patches projected onto the closure), so a change outside the closure keeps
# their cache keys and layers.
FROM base AS manifests
COPY --parents \
  package.json bun.lock patches/ scripts/package.json \
  packages/*/package.json packages/*/packages/*/package.json \
  packages/docs/wiki/package.json \
  packages/homelab/images/caddy-s3proxy/plugin/package.json \
  packages/homelab/src/cdk8s/package.json \
  packages/homelab/src/helm-types/package.json \
  packages/homelab/src/talos/seccomp/package.json \
  /workspace/
COPY --parents \
  ci/scripts/images/workspace-manifests.ts \
  ci/scripts/images/install-projection/install-projection.ts \
  ci/scripts/selectors/select-image-targets-workspaces.ts \
  packages/ops-model/src/images/image-selection-lockfile.ts \
  /tools/
RUN bun /tools/ci/scripts/images/workspace-manifests.ts /workspace /closure \
  'starlight-karma-bot'

# ── deps: full install (dev deps) — feeds the prisma generate below ─────────
FROM base AS deps
COPY --parents bunfig.toml ./
COPY --from=manifests /closure/install/ ./
RUN bun install --frozen-lockfile --filter 'starlight-karma-bot'
COPY --from=manifests /closure/workspaces/ ./

# ── build: generate the Prisma client (output is gitignored, produced here) ──
FROM deps AS build
COPY --parents \
  tsconfig.base.json \
  packages/starlight-karma-bot \
  ./
RUN cd packages/starlight-karma-bot && bun run generate

# ── prod-deps: production-only node_modules, cached on manifests ────────────
FROM base AS prod-deps
COPY --parents bunfig.toml ./
COPY --from=manifests /closure/install/ ./
RUN bun install --frozen-lockfile --production --filter 'starlight-karma-bot'
# Bun can skip the .bin links between dependency-cycle members on a cold
# install; complete them so the production tree reproduces.
COPY ci/scripts/images/complete-bin-links.ts /tools/
RUN bun /tools/complete-bin-links.ts node_modules/.bun
COPY --from=manifests /closure/workspaces/ ./

# ── runtime: COPY-only — no install, no build tooling, no network ───────────
FROM base AS runtime
# The isolated-linker tree uses relative symlinks (store at node_modules/.bun),
# so copying the whole install root between same-rooted stages is safe. Kept
# BEFORE the source COPY so a source edit doesn't re-push this layer.
COPY --from=prod-deps --exclude=package.json --exclude=bun.lock --exclude=bunfig.toml --exclude=patches /app/ /app/
# Scoped source closure; root tsconfig kept for uniformity with the other app
# images. config/feature-flags export straight from `src/*.ts`, and the
# isolated linker installs them as symlinks into these directories, so their
# source has to be present or the bot dies at boot with "Cannot find module".
COPY --parents \
  tsconfig.base.json \
  packages/starlight-karma-bot \
  packages/config \
  packages/errors-config \
  packages/feature-flags \
  ./
# Bake Prisma's engines into the production dependency tree. Bun's production
# install omits lifecycle scripts, so the CLI would otherwise download engines
# on first use — and both runtime and smoke execute as uid 1000 over root-owned
# node_modules, which correctly prevents that startup write (the EACCES
# crash-loop in #1682). Generating once as root here leaves `migrate deploy`
# read-only at runtime.
# Prisma's CLI records per-run state under $HOME; keep it out of the layer.
RUN cd packages/starlight-karma-bot && CHECKPOINT_DISABLE=1 bunx --trust prisma generate \
 && rm -rf "$HOME/.cache/checkpoint-nodejs" "$HOME/.config/prisma-nodejs"
COPY --from=build /app/packages/starlight-karma-bot/generated packages/starlight-karma-bot/generated

# Version/revision metadata — starlight's config requires VERSION and GIT_SHA
# at boot.
ARG VERSION=dev
ARG GIT_SHA=unknown
ENV VERSION=${VERSION}
ENV GIT_SHA=${GIT_SHA}
ENV NODE_ENV=production
# The Prisma CLI runs at container start (migrations); keep its update-check
# telemetry (checkpoint.prisma.io) off so it never attempts denied egress.
ENV CHECKPOINT_DISABLE=1
LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"

# The bot exposes a health server (default 8000; see src/health.ts).
EXPOSE 8000

# Health check reuses the in-repo health probe (unchanged from the old image).
# Exec form (DL3025) with an explicit shell: the `|| exit 1` normalizes any
# probe exit code to 1, since HEALTHCHECK reserves codes other than 0/1.
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD ["/bin/sh", "-c", "bun run packages/starlight-karma-bot/src/health.ts || exit 1"]

# Run as the base image's non-root `bun` user (uid/gid 1000), addressed
# numerically so the container runtime and Kubernetes runAsNonRoot admission
# resolve it without a passwd lookup. The COPY'd node_modules tree is
# root-owned but read-only at runtime.
USER 1000:1000

# Run from the package dir so Bun resolves this package's tsconfig and imports
# map (the `#src/*` and `#generated/*` subpaths). The entrypoint applies pending
# migrations before starting Discord.
WORKDIR /app/packages/starlight-karma-bot
CMD ["bun", "scripts/start.ts"]

FROM runtime AS smoke
# The smoke harness ships in CI context only — the scoped source COPY
# excludes ci/, so stage it here (never in the pushed image stage).
COPY ci/scripts/images/smoke-app-in-image.ts /app/ci/scripts/images/smoke-app-in-image.ts
ARG SMOKE_TARGET=starlight-karma-bot
ENV CI_IMAGE_SMOKE_TARGET=${SMOKE_TARGET}
# Smoke runs as the non-root deploy uid (1000, the app deployment convention),
# never root: a root smoke cannot see uid-1000-only failures — the Prisma
# engines EACCES crash-loop (#1682) passed root smoke and died in prod. HOME
# points at /tmp so any tool cache has a writable target.
USER 1000:1000
ENV HOME=/tmp
RUN bun /app/ci/scripts/images/smoke-app-in-image.ts

FROM runtime AS image
