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
  '@shepherdjerred/storm-stats'

# Add each workspace dependency's directory to this COPY as the service gains
# them. The build-only storm-theme is bundled into dist/client, assets included.
FROM base AS sources
COPY --parents bunfig.toml ./
COPY --from=manifests /closure/install/ ./
RUN bun install --frozen-lockfile --filter '@shepherdjerred/storm-stats'
COPY --from=manifests /closure/workspaces/ ./
COPY --parents tsconfig.base.json packages/storm-stats packages/storm-theme packages/config packages/console-server packages/feature-flags packages/oxlint-config packages/loaded packages/errors-config packages/text ./

FROM sources AS build
RUN bun build --compile --aot --outfile=/out/storm-stats packages/storm-stats/src/index.ts

FROM sources AS client-build
ARG VERSION=dev
ENV VITE_RELEASE=${VERSION}
RUN cd packages/storm-stats && bun run build

FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS runtime
COPY --from=build /out/storm-stats /usr/local/bin/storm-stats
COPY --from=client-build /app/packages/storm-stats/dist/client/ /usr/share/storm-stats/client/
# The Bugsink release; declared after the build steps so it never busts caches.
ARG VERSION=dev
ENV VERSION=${VERSION} \
    STORM_STATS_CLIENT_ROOT=/usr/share/storm-stats/client \
    NODE_ENV=production \
    HOME=/tmp
LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"
EXPOSE 7420 7421 7422
USER 1000:1000
CMD ["/usr/local/bin/storm-stats"]

FROM runtime AS smoke
RUN /usr/local/bin/storm-stats --smoke

FROM runtime AS image
