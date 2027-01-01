# syntax=docker/dockerfile:1-labs@sha256:36366b12c1dffb228bb25e9feffb73707b93388f084f4927d2b7686dba29e76a
FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS base
WORKDIR /app

# ── manifests: the install closure's manifests and projected lockfile ───────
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
  '@shepherdjerred/orange' '@shepherdjerred/llm-models'

FROM base AS deps
COPY --parents bunfig.toml ./
COPY --from=manifests /closure/install/ ./
RUN bun install --frozen-lockfile --filter '@shepherdjerred/orange' --filter '@shepherdjerred/llm-models'
COPY --from=manifests /closure/workspaces/ ./

FROM deps AS sources
COPY --parents tsconfig.base.json packages/orange packages/agent-identity packages/analytics-client packages/config packages/oxlint-config packages/feature-flags packages/errors-config packages/llm-models packages/llm-observability packages/llm-policy packages/llm-runtime packages/loaded packages/prisma-migrator packages/s3-signed-request ./
RUN (cd packages/llm-models && bun run build) && (cd packages/orange && CHECKPOINT_DISABLE=1 bun run generate)

FROM sources AS build
RUN bun build --compile --aot --outfile=/out/orange packages/orange/src/index.ts

FROM sources AS client-build
ARG VERSION=dev
ENV VITE_RELEASE=${VERSION}
RUN cd packages/orange && bun run build:client

FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS runtime
COPY --from=build /out/orange /usr/local/bin/orange
COPY --from=build /etc/ssl/certs/ /etc/ssl/certs/
COPY --from=client-build /app/packages/orange/dist/client/ /usr/share/orange/client/
COPY --from=build /app/packages/orange/prisma/migrations/ /usr/share/orange/prisma/migrations/
# The Errors release; declared after the build steps so it never busts caches.
ARG VERSION=dev
ENV VERSION=${VERSION} \
    NODE_ENV=production \
    HOME=/tmp \
    ORANGE_CLIENT_ROOT=/usr/share/orange/client \
    ORANGE_MIGRATIONS_DIR=/usr/share/orange/prisma/migrations
LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"
EXPOSE 7450 7451 9470
USER 1000:1000
CMD ["/usr/local/bin/orange"]

FROM runtime AS smoke
RUN /usr/local/bin/orange --smoke

FROM runtime AS image
