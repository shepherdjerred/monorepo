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
  '@shepherdjerred/errors'

FROM base AS deps
COPY --parents bunfig.toml ./
COPY --from=manifests /closure/install/ ./
RUN bun install --frozen-lockfile --filter '@shepherdjerred/errors'
COPY --from=manifests /closure/workspaces/ ./

FROM deps AS sources
# The client build bundles console-ui and console-client. The server starts on
# console-server and renders email with ops-model and mail.
COPY --parents tsconfig.base.json packages/errors packages/console-ui packages/console-client packages/console-server packages/errors-config packages/ops-model packages/config packages/feature-flags packages/mail/src/sender packages/mail/src/shared packages/oxlint-config packages/loaded packages/otel-ts packages/prisma-migrator packages/tracker ./
RUN cd packages/errors && CHECKPOINT_DISABLE=1 bun run generate

FROM sources AS build
RUN bun build --compile --aot --outfile=/out/errors packages/errors/src/index.ts

FROM sources AS client-build
ARG VERSION=dev
ENV VITE_RELEASE=${VERSION}
RUN cd packages/errors && bun run build

FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS runtime
COPY --from=build /out/errors /usr/local/bin/errors
COPY --from=build /etc/ssl/certs/ /etc/ssl/certs/
COPY --from=client-build /app/packages/errors/dist/client/ /usr/share/errors/client/
COPY --from=build /app/packages/errors/prisma/migrations/ /usr/share/errors/prisma/migrations/
# The release version; declared after the build steps so it never busts caches.
ARG VERSION=dev
ENV VERSION=${VERSION} \
    NODE_ENV=production \
    HOME=/tmp \
    ERRORS_CLIENT_ROOT=/usr/share/errors/client \
    ERRORS_MIGRATIONS_DIR=/usr/share/errors/prisma/migrations
LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"
EXPOSE 7370 7371
USER 1000:1000
CMD ["/usr/local/bin/errors"]

FROM runtime AS smoke
RUN /usr/local/bin/errors --smoke

FROM runtime AS image
