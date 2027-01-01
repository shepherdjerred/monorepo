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
  '@shepherdjerred/test-engine'

FROM base AS deps
COPY --parents bunfig.toml ./
COPY --from=manifests /closure/install/ ./
RUN bun install --frozen-lockfile --filter '@shepherdjerred/test-engine'
COPY --from=manifests /closure/workspaces/ ./

FROM deps AS build
COPY --parents tsconfig.base.json packages/test-engine packages/errors-config packages/config packages/feature-flags packages/console-client packages/console-server packages/console-ui packages/loaded packages/ops-model packages/prisma-migrator ./
RUN cd packages/test-engine && CHECKPOINT_DISABLE=1 bun run generate && bun run build
RUN bun build --compile --aot --outfile=/out/test-engine packages/test-engine/src/index.ts

FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS runtime
COPY --from=build /out/test-engine /usr/local/bin/test-engine
COPY --from=build /etc/ssl/certs/ /etc/ssl/certs/
COPY --from=build /app/packages/test-engine/dist/client/ /usr/share/test-engine/client/
COPY --from=build /app/packages/test-engine/prisma/migrations/ /usr/share/test-engine/prisma/migrations/
# The Bugsink release; declared after the build steps so it never busts caches.
ARG VERSION=dev
ENV VERSION=${VERSION} \
    NODE_ENV=production \
    HOME=/tmp \
    TEST_ENGINE_CLIENT_ROOT=/usr/share/test-engine/client \
    TEST_ENGINE_MIGRATIONS_DIR=/usr/share/test-engine/prisma/migrations
LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"
EXPOSE 7420
USER 1000:1000
CMD ["/usr/local/bin/test-engine"]

FROM runtime AS smoke
RUN /usr/local/bin/test-engine --smoke

FROM runtime AS image
