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
COPY --from=manifests /closure/install/ ./
RUN bun install --frozen-lockfile --filter '@shepherdjerred/delivery'
COPY --from=manifests /closure/workspaces/ ./

FROM deps AS sources
COPY --parents tsconfig.base.json packages/delivery packages/console-ui packages/console-client packages/console-server packages/config packages/feature-flags packages/ops-model packages/ops-clients packages/version-catalog packages/oxlint-config packages/loaded packages/errors-config packages/prisma-migrator ./
RUN cd packages/delivery && CHECKPOINT_DISABLE=1 bun run generate

FROM sources AS build
RUN bun build --compile --aot --outfile=/out/delivery packages/delivery/src/server/index.ts

FROM sources AS client-build
ARG VERSION=dev
ENV VITE_RELEASE=${VERSION}
RUN cd packages/delivery && bun run build

FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS runtime
COPY --from=native-tools /usr/local/bin/kubectl /usr/local/bin/kubectl
COPY --from=build /out/delivery /usr/local/bin/delivery
COPY --from=build /etc/ssl/certs/ /etc/ssl/certs/
COPY --from=client-build /app/packages/delivery/dist/client/ /usr/share/delivery/client/
COPY --from=build /app/packages/delivery/prisma/migrations/ /usr/share/delivery/prisma/migrations/
ARG VERSION=dev
ARG GIT_SHA=unknown
ENV VERSION=${VERSION} \
    GIT_SHA=${GIT_SHA} \
    NODE_ENV=production \
    HOME=/tmp \
    DELIVERY_CLIENT_ROOT=/usr/share/delivery/client \
    DELIVERY_MIGRATIONS_DIR=/usr/share/delivery/prisma/migrations
LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"
EXPOSE 7353
USER 1000:1000
CMD ["/usr/local/bin/delivery"]

FROM runtime AS smoke
RUN kubectl version --client && /usr/local/bin/delivery --smoke

FROM runtime AS image
