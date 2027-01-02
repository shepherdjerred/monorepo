# syntax=docker/dockerfile:1-labs@sha256:36366b12c1dffb228bb25e9feffb73707b93388f084f4927d2b7686dba29e76a
FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS base
WORKDIR /app

# ── manifests: the install closure's manifests and projected lockfile ───────
FROM base AS manifests
COPY --parents \
  package.json bun.lock patches/ scripts/package.json \
  packages/*/package.json packages/*/packages/*/package.json \
  packages/docs/wiki/package.json \
  packages/homelab/images/caddy-s3proxy/plugin/package.json packages/homelab/src/cdk8s/package.json \
  packages/homelab/src/helm-types/package.json packages/homelab/src/talos/seccomp/package.json \
  /workspace/
COPY --parents \
  ci/scripts/images/workspace-manifests.ts \
  ci/scripts/images/install-projection/install-projection.ts \
  ci/scripts/selectors/select-image-targets-workspaces.ts \
  packages/ops-model/src/images/image-selection-lockfile.ts \
  /tools/
RUN bun /tools/ci/scripts/images/workspace-manifests.ts /workspace /closure \
  '@shepherdjerred/support'

FROM base AS deps
COPY --parents bunfig.toml ./
COPY --from=manifests /closure/install/ ./
RUN bun install --frozen-lockfile --filter '@shepherdjerred/support'
COPY --from=manifests /closure/workspaces/ ./

FROM deps AS build
COPY --parents tsconfig.base.json packages/support packages/agent-identity packages/loaded packages/oxlint-config packages/config packages/feature-flags packages/flags packages/errors-config packages/console-ui packages/console-client packages/console-server packages/ops-model ./
RUN cd packages/support && bun run generate
ARG VERSION=dev
ENV VITE_RELEASE=${VERSION}
RUN cd packages/support && bun run build

FROM base AS prod-deps
COPY --parents bunfig.toml ./
COPY --from=manifests /closure/install/ ./
RUN bun install --frozen-lockfile --production --filter '@shepherdjerred/support'
COPY ci/scripts/images/complete-bin-links.ts /tools/
RUN bun /tools/complete-bin-links.ts node_modules/.bun
COPY --from=manifests /closure/workspaces/ ./

FROM base AS runtime
RUN --mount=type=bind,source=ci/scripts/apt-snapshot.sh,target=/tmp/apt-snapshot.sh \
    bash /tmp/apt-snapshot.sh && apt-get update && apt-get install -y --no-install-recommends git=1:2.47.3-0+deb13u1 \
 && rm -rf /var/lib/apt/lists/*
COPY --from=prod-deps --exclude=package.json --exclude=bun.lock --exclude=bunfig.toml --exclude=patches /app/ /app/
COPY --from=build --exclude=node_modules /app/packages/support /app/packages/support
COPY --parents tsconfig.base.json packages/agent-identity packages/config packages/feature-flags packages/flags packages/errors-config packages/console-server packages/ops-model ./
COPY --parents packages/llm-runtime packages/llm-policy packages/llm-observability packages/llm-models ./
COPY --parents packages/s3-signed-request ./
# Prisma's CLI records per-run state under $HOME; keep it out of the layer.
RUN cd packages/support && CHECKPOINT_DISABLE=1 bunx --no-install --trust prisma generate \
 && rm -rf "$HOME/.cache/checkpoint-nodejs" "$HOME/.config/prisma-nodejs"
WORKDIR /app/packages/support
# The Errors release; declared after the build steps so it never busts caches.
ARG VERSION=dev
ENV VERSION=${VERSION}
ENV NODE_ENV=production HOME=/tmp
ENV CHECKPOINT_DISABLE=1
LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"
EXPOSE 7486
USER 1000:1000
CMD ["bun", "src/index.ts"]

FROM runtime AS smoke
COPY ci/scripts/images/smoke-app-in-image.ts /app/ci/scripts/images/smoke-app-in-image.ts
ARG SMOKE_TARGET=support
ENV CI_IMAGE_SMOKE_TARGET=${SMOKE_TARGET}
RUN bunx --no-install prisma --version && \
    bun /app/ci/scripts/images/smoke-app-in-image.ts

FROM runtime AS source-checkout
ARG GIT_SHA
RUN bun src/code-drafts/package-checkout.ts /tmp/support-code "${GIT_SHA}"

FROM runtime AS image
COPY --from=source-checkout --chown=1000:1000 /tmp/support-code/.git /opt/support-code/.git
