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
  '@shepherdjerred/storm-account'

FROM base AS sources
COPY --parents bunfig.toml ./
COPY --from=manifests /closure/install/ ./
RUN bun install --frozen-lockfile --filter '@shepherdjerred/storm-account'
COPY --from=manifests /closure/workspaces/ ./
COPY --parents tsconfig.base.json \
  packages/storm-account packages/storm-theme packages/errors-config packages/config packages/console-server packages/feature-flags packages/loaded packages/text \
  packages/the-storm/contracts/player-settings.json ./

FROM sources AS build
RUN bun build --compile --aot --outfile=/out/storm-account packages/storm-account/src/server/index.ts

FROM sources AS client-build
ARG VERSION=dev
ENV VITE_RELEASE=${VERSION}
RUN cd packages/storm-account && bun run build:client

FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS runtime
COPY --from=build /out/storm-account /usr/local/bin/storm-account
COPY --from=client-build /app/packages/storm-account/dist/client/ /usr/share/storm-account/client/
ARG VERSION=dev
ENV VERSION=${VERSION} \
    STORM_ACCOUNT_CLIENT_ROOT=/usr/share/storm-account/client \
    NODE_ENV=production \
    HOME=/tmp
LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"
EXPOSE 7424 7425 9464
USER 1000:1000
CMD ["/usr/local/bin/storm-account"]

FROM runtime AS smoke
RUN /usr/local/bin/storm-account --smoke

FROM runtime AS image
