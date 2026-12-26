# syntax=docker/dockerfile:1-labs@sha256:36366b12c1dffb228bb25e9feffb73707b93388f084f4927d2b7686dba29e76a
FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS base
WORKDIR /app

FROM base AS manifests
COPY --parents \
  package.json bun.lock patches/ scripts/package.json \
  packages/*/package.json packages/*/packages/*/package.json \
  packages/docs/wiki/package.json \
  packages/homelab/src/cdk8s/package.json \
  packages/homelab/src/helm-types/package.json \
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
COPY --from=manifests /closure/ ./
RUN bun install --frozen-lockfile --filter '@shepherdjerred/media'

FROM deps AS build
COPY --parents tsconfig.base.json packages/media packages/config packages/feature-flags packages/oxlint-config packages/loaded ./
RUN cd packages/media && bun run generate && bun run build

FROM base AS prod-deps
COPY --parents bunfig.toml ./
COPY --from=manifests /closure/ ./
RUN bun install --frozen-lockfile --production --filter '@shepherdjerred/media'
COPY ci/scripts/images/complete-bin-links.ts /tools/
RUN bun /tools/complete-bin-links.ts node_modules/.bun

FROM base AS runtime
COPY --from=prod-deps --exclude=package.json --exclude=bun.lock --exclude=bunfig.toml --exclude=patches /app/ /app/
COPY --from=build --exclude=node_modules /app/packages/media /app/packages/media
# Notifications send through the mail client (`@shepherdjerred/mail/sender`) and
# variant matching calls `@shepherdjerred/llm-runtime` through `llm-gateway`.
COPY --parents packages/config packages/feature-flags packages/console-server/src packages/bugsink-config packages/mail/src/sender packages/mail/src/shared packages/llm-runtime packages/llm-models packages/llm-observability packages/agent-identity packages/s3-signed-request ./
WORKDIR /app/packages/media
RUN bunx --no-install --trust prisma generate \
    && rm -rf "$HOME/.cache/checkpoint-nodejs" "$HOME/.config/prisma-nodejs"
ENV NODE_ENV=production HOME=/tmp
# The Prisma CLI runs at container start (migrations); keep its update-check
# telemetry (checkpoint.prisma.io) off so it never attempts denied egress.
ENV CHECKPOINT_DISABLE=1
LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"
EXPOSE 7352
USER 1000:1000
CMD ["bun", "src/server/index.ts"]

# The smoke stage boots the real API against a disposable migrated PostgreSQL
# cluster. These database tools never enter the final application image.
FROM runtime AS smoke
USER 0:0
SHELL ["/bin/bash", "-o", "pipefail", "-c"]
# The application runtime is inherited unchanged; the database tools exist only
# in this test stage.
# hadolint ignore=DL3008
RUN --mount=type=bind,source=ci/scripts/apt-snapshot.sh,target=/tmp/apt-snapshot.sh \
    bash /tmp/apt-snapshot.sh && apt-get update && apt-get install -y --no-install-recommends ca-certificates curl libxml2 && rm -rf /var/lib/apt/lists/*
# renovate: datasource=github-releases depName=theseus-rs/postgresql-binaries
ARG POSTGRESQL_BINARIES_VERSION=18.7.0
RUN set -eu; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in amd64) pgarch=x86_64 ;; arm64) pgarch=aarch64 ;; *) exit 1 ;; esac; \
    base="https://github.com/theseus-rs/postgresql-binaries/releases/download/${POSTGRESQL_BINARIES_VERSION}"; \
    tarball="postgresql-${POSTGRESQL_BINARIES_VERSION}-${pgarch}-unknown-linux-gnu.tar.gz"; \
    curl -fsSL "$base/$tarball" -o /tmp/postgresql.tar.gz; \
    curl -fsSL "$base/$tarball.sha256" -o /tmp/postgresql.sha256; \
    expected="$(awk '{print $1}' /tmp/postgresql.sha256)"; \
    actual="$(sha256sum /tmp/postgresql.tar.gz | awk '{print $1}')"; \
    test -n "$expected"; test "$expected" = "$actual"; \
    mkdir -p /opt/postgresql; \
    tar -xzf /tmp/postgresql.tar.gz -C /opt/postgresql --strip-components=1; \
    rm /tmp/postgresql.tar.gz /tmp/postgresql.sha256
ENV PATH="/opt/postgresql/bin:${PATH}"
USER 1000:1000
RUN bun scripts/image-smoke.ts

FROM runtime AS image
