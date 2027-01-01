# syntax=docker/dockerfile:1-labs@sha256:36366b12c1dffb228bb25e9feffb73707b93388f084f4927d2b7686dba29e76a
FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS base
WORKDIR /app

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
  '@shepherdjerred/media'

FROM base AS deps
COPY --parents bunfig.toml ./
COPY --from=manifests /closure/install/ ./
RUN bun install --frozen-lockfile --filter '@shepherdjerred/media'
COPY --from=manifests /closure/workspaces/ ./

FROM deps AS sources
# Notifications send through the mail client (`@shepherdjerred/mail/sender`) and
# variant matching calls `@shepherdjerred/llm-runtime` through `llm-gateway`.
# The Support client needs the router and its direct type imports during AOT.
COPY --parents \
  tsconfig.base.json \
  packages/media \
  packages/config \
  packages/feature-flags \
  packages/oxlint-config \
  packages/loaded \
  packages/console-server/src \
  packages/ops-clients/src/support \
  packages/ops-model/src/support \
  packages/support/src/router.ts \
  packages/support/src/code-drafts/generate.ts \
  packages/support/src/store/index.ts \
  packages/errors-config \
  packages/mail/src/sender \
  packages/mail/src/shared \
  packages/llm-policy \
  packages/llm-runtime \
  packages/llm-models \
  packages/llm-observability \
  packages/agent-identity \
  packages/prisma-migrator \
  packages/s3-signed-request \
  ./
RUN cd packages/media && CHECKPOINT_DISABLE=1 bun run generate

FROM sources AS build
RUN bun build --compile --aot --outfile=/out/media packages/media/src/server/index.ts

FROM sources AS client-build
ARG VERSION=dev
ARG VITE_ERRORS_DSN=""
ENV VITE_RELEASE=${VERSION}
ENV VITE_ERRORS_DSN=${VITE_ERRORS_DSN}
RUN cd packages/media && bun run build

FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS runtime
COPY --from=build /out/media /usr/local/bin/media
COPY --from=build /etc/ssl/certs/ /etc/ssl/certs/
COPY --from=client-build /app/packages/media/dist/ /usr/share/media/client/
COPY --from=build /app/packages/media/prisma/migrations/ /usr/share/media/prisma/migrations/
ARG VERSION=dev
ENV VERSION=${VERSION} \
    NODE_ENV=production \
    HOME=/tmp \
    MEDIA_CLIENT_ROOT=/usr/share/media/client \
    MEDIA_MIGRATIONS_DIR=/usr/share/media/prisma/migrations
LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"
LABEL red.sjer.delivery.media-schema-generations="2"
EXPOSE 7352
USER 1000:1000
CMD ["/usr/local/bin/media"]

FROM runtime AS smoke
RUN /usr/local/bin/media --smoke

FROM runtime AS image
