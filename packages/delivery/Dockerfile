# syntax=docker/dockerfile:1-labs@sha256:36366b12c1dffb228bb25e9feffb73707b93388f084f4927d2b7686dba29e76a
FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS base
WORKDIR /app

FROM base AS native-tools
SHELL ["/bin/bash", "-o", "pipefail", "-c"]
# renovate: datasource=github-releases depName=kubernetes/kubernetes
ARG KUBECTL_VERSION=v1.38.0
ARG KUBECTL_SHA256_AMD64=1926169e7cc6b4db41157ea544fb523ef2bf610602d2685839e5628fea9c6cdd
ARG KUBECTL_SHA256_ARM64=221b7e17e75568a6b65f8c73e8c2db5392784c0083328b83e9c80e603817eee0
ARG TARGETARCH
# Bun's HTTPS client avoids extra unpinned build tools; verify against the
# committed per-arch SHA-256 via sha256sum.
RUN set -eu; \
    case "${TARGETARCH}" in \
      amd64) sha256="${KUBECTL_SHA256_AMD64}" ;; \
      arm64) sha256="${KUBECTL_SHA256_ARM64}" ;; \
      *) echo "Unsupported kubectl architecture: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    bun -e '\
    const arch = process.env.TARGETARCH; \
    const url = "https://dl.k8s.io/release/" + process.env.KUBECTL_VERSION + "/bin/linux/" + arch + "/kubectl"; \
    const response = await fetch(url); \
    if (!response.ok) throw new Error("Pinned kubectl download failed: HTTP " + response.status); \
    await Bun.write("/usr/local/bin/kubectl", new Uint8Array(await response.arrayBuffer())); \
    '; \
    printf '%s  %s\n' "$sha256" /usr/local/bin/kubectl | sha256sum -c -; \
    chmod 0755 /usr/local/bin/kubectl; \
    kubectl version --client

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
  '@shepherdjerred/delivery'

FROM base AS deps
COPY --parents bunfig.toml ./
COPY --from=manifests /closure/ ./
RUN bun install --frozen-lockfile --filter '@shepherdjerred/delivery'

FROM deps AS build
ARG VERSION=dev
ENV VITE_RELEASE=${VERSION}
# console-ui and console-client export TypeScript source the client build
# bundles; they are devDependencies, so the runtime image never needs them.
# console-server is a runtime dependency (the tRPC root), copied again below.
COPY --parents tsconfig.base.json packages/delivery packages/console-ui packages/console-client packages/console-server packages/config packages/feature-flags packages/ops-model packages/ops-clients packages/version-catalog packages/oxlint-config packages/loaded packages/bugsink-config ./
RUN cd packages/delivery && bun run generate && bun run build

FROM base AS prod-deps
COPY --parents bunfig.toml ./
COPY --from=manifests /closure/ ./
RUN bun install --frozen-lockfile --production --filter '@shepherdjerred/delivery'
# Bun can skip the .bin links between dependency-cycle members on a cold
# install; complete them so the production tree reproduces.
COPY ci/scripts/images/complete-bin-links.ts /tools/
RUN bun /tools/complete-bin-links.ts node_modules/.bun

FROM base AS runtime
COPY --from=native-tools /usr/local/bin/kubectl /usr/local/bin/kubectl
COPY --from=prod-deps --exclude=package.json --exclude=bun.lock --exclude=bunfig.toml --exclude=patches /app/ /app/
COPY --from=manifests /closure/package.json /closure/bun.lock /app/
COPY bunfig.toml /app/
COPY --from=build --exclude=node_modules /app/packages/delivery /app/packages/delivery
COPY --parents packages/config packages/console-server packages/feature-flags packages/ops-model packages/ops-clients packages/version-catalog packages/bugsink-config ./
# Prisma's CLI records per-run state under $HOME; keep it out of the layer.
RUN cd packages/delivery && CHECKPOINT_DISABLE=1 bunx --no-install --trust prisma generate \
 && rm -rf "$HOME/.cache/checkpoint-nodejs" "$HOME/.config/prisma-nodejs"
WORKDIR /app/packages/delivery
ARG VERSION=dev
ARG GIT_SHA=unknown
ENV VERSION=${VERSION} GIT_SHA=${GIT_SHA}
ENV NODE_ENV=production HOME=/tmp
# The Prisma CLI runs at container start (migrations); keep its update-check
# telemetry (checkpoint.prisma.io) off so it never attempts denied egress.
ENV CHECKPOINT_DISABLE=1
LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"
EXPOSE 7353
USER 1000:1000
CMD ["bun", "src/server/index.ts"]

FROM runtime AS smoke
COPY ci/scripts/images/smoke-app-in-image.ts /app/ci/scripts/images/smoke-app-in-image.ts
ARG SMOKE_TARGET=delivery
ENV CI_IMAGE_SMOKE_TARGET=${SMOKE_TARGET}
RUN bunx --no-install prisma --version && bun /app/ci/scripts/images/smoke-app-in-image.ts

FROM runtime AS image
