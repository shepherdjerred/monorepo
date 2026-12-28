# syntax=docker/dockerfile:1-labs@sha256:36366b12c1dffb228bb25e9feffb73707b93388f084f4927d2b7686dba29e76a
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
  '@shepherdjerred/alert-dashboard'

FROM base AS deps
COPY --parents bunfig.toml ./
COPY --from=manifests /closure/ ./
RUN bun install --frozen-lockfile --filter '@shepherdjerred/alert-dashboard'

FROM deps AS build
ARG VERSION=dev
ENV VITE_RELEASE=${VERSION}
# The workspace packages below export TypeScript source. Vite follows their
# export maps and bundles console-client and console-ui into the browser app.
# The bundle includes Incidents pages, so generate its Prisma client here.
COPY --parents \
  tsconfig.base.json \
  packages/agent-identity \
  packages/agents \
  packages/alert-dashboard \
  packages/browser \
  packages/console-client \
  packages/console-server \
  packages/bugsink-config \
  packages/console-ui \
  packages/incidents \
  packages/merge \
  packages/security \
  packages/oxlint-config \
  packages/experiments \
  packages/flags \
  packages/loaded \
  packages/ops-model \
  packages/ops-clients \
  packages/llm-observability \
  packages/llm-models \
  packages/s3-signed-request \
  packages/config \
  packages/feature-flags \
  packages/flags \
  ./
RUN cd packages/incidents && bun run generate
RUN cd packages/security && bun run generate
RUN cd packages/alert-dashboard && bun run generate && bun run build

FROM base AS prod-deps
COPY --parents bunfig.toml ./
COPY --from=manifests /closure/ ./
RUN bun install --frozen-lockfile --production --filter '@shepherdjerred/alert-dashboard'
# Bun can skip the .bin links between dependency-cycle members on a cold
# install; complete them so the production tree reproduces.
COPY ci/scripts/images/complete-bin-links.ts /tools/
RUN bun /tools/complete-bin-links.ts node_modules/.bun

FROM base AS runtime
COPY --from=prod-deps --exclude=package.json --exclude=bun.lock --exclude=bunfig.toml --exclude=patches /app/ /app/
# Preserve the production install's isolated-linker symlinks. The development
# install can use different peer-context hashes, so copying its node_modules
# over this tree would point at packages that do not exist in prod-deps.
COPY --from=build --exclude=node_modules /app/packages/alert-dashboard /app/packages/alert-dashboard
# These are production dependencies, so the prod install symlinks them; without
# the source here those symlinks dangle in the runtime image. The LLM module
# hydrates archived payloads through llm-observability, which in turn imports
# llm-models and s3-signed-request from source.
# Hub's Agents and LLM modules use operator authentication, which imports
# console-server, and federated search routes import shared schemas from
# console-client.
# Prisma loads packages/incidents/prisma.config.ts with that package's
# tsconfig, which extends the root base config; `prisma migrate deploy` in the
# init container needs it too.
COPY --parents \
  tsconfig.base.json \
  packages/agent-identity \
  packages/console-client \
  packages/console-server \
  packages/bugsink-config \
  packages/loaded \
  packages/experiments/src \
  packages/flags \
  packages/mail/src/sender \
  packages/mail/src/shared \
  packages/ops-model \
  packages/ops-clients \
  packages/llm-observability \
  packages/llm-models \
  packages/s3-signed-request \
  packages/config \
  packages/feature-flags \
  packages/flags \
  packages/incidents \
  packages/merge \
  packages/security \
  ./
# Bake Prisma's migration engines into the production dependency tree. Bun's
# production install omits lifecycle scripts, so the CLI would otherwise
# download engines on first use. Runtime executes as uid 1000 over root-owned
# node_modules, which correctly prevents that startup write. Generating once as
# root here keeps `prisma migrate deploy` read-only at runtime.
# Prisma's CLI records per-run state under $HOME; keep it out of the layer.
# The incidents client is generated the same way: Hub's server imports it, and
# its init container runs `prisma migrate deploy` from packages/incidents.
RUN cd packages/alert-dashboard && CHECKPOINT_DISABLE=1 bunx --no-install --trust prisma generate \
 && cd ../incidents && CHECKPOINT_DISABLE=1 bunx --no-install --trust prisma generate \
 && cd ../security && CHECKPOINT_DISABLE=1 bunx --no-install --trust prisma generate \
 && rm -rf "$HOME/.cache/checkpoint-nodejs" "$HOME/.config/prisma-nodejs"
WORKDIR /app/packages/alert-dashboard
ARG VERSION=dev
ENV VERSION=${VERSION}
ENV NODE_ENV=production HOME=/tmp
# The Prisma CLI runs at container start (migrations); keep its update-check
# telemetry (checkpoint.prisma.io) off so it never attempts denied egress.
ENV CHECKPOINT_DISABLE=1
LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"
EXPOSE 7341
USER 1000:1000
CMD ["bun", "src/server/index.ts"]

FROM runtime AS smoke
COPY ci/scripts/images/smoke-app-in-image.ts /app/ci/scripts/images/smoke-app-in-image.ts
ARG SMOKE_TARGET=alert-dashboard
ENV CI_IMAGE_SMOKE_TARGET=${SMOKE_TARGET}
# Exercise Prisma as the deployed non-root user so a missing baked engine fails
# the image gate instead of crash-looping the migration init container.
RUN cd /app/packages/alert-dashboard && bunx --no-install prisma --version
RUN cd /app/packages/incidents && bunx --no-install prisma --version
RUN cd /app/packages/security && bunx --no-install prisma --version
RUN bun /app/ci/scripts/images/smoke-app-in-image.ts

FROM runtime AS image
