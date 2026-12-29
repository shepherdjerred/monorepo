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
  '@shepherdjerred/agents'

FROM base AS prod-deps
COPY --parents bunfig.toml ./
COPY --from=manifests /closure/ ./
RUN bun install --frozen-lockfile --production --filter '@shepherdjerred/agents'
# Bun can skip the .bin links between dependency-cycle members on a cold
# install; complete them so the production tree reproduces.
COPY ci/scripts/images/complete-bin-links.ts /tools/
RUN bun /tools/complete-bin-links.ts node_modules/.bun

FROM base AS runtime
SHELL ["/bin/bash", "-o", "pipefail", "-c"]
# apt-snapshot.sh pins every package to one dated archive.
# hadolint ignore=DL3008
RUN --mount=type=bind,source=ci/scripts/apt-snapshot.sh,target=/tmp/apt-snapshot.sh \
    bash /tmp/apt-snapshot.sh && apt-get update -qq \
 && apt-get install -y -qq --no-install-recommends ca-certificates curl netcat-openbsd openssh-client \
 && rm -rf /var/lib/apt/lists/*
ARG TARGETARCH
RUN --mount=type=bind,source=packages/version-catalog/src/catalog.json,target=/tmp/catalog.json \
    set -eu; \
    case "${TARGETARCH:-$(dpkg --print-architecture)}" in \
      amd64) hc_arch="x86_64" ;; \
      arm64) hc_arch="aarch64" ;; \
      *) echo "Unsupported TARGETARCH: ${TARGETARCH:-unknown}" >&2; exit 1 ;; \
    esac; \
    read -r hc_version hc_sha < <(bun -e 'const arch = process.argv[1]; const catalog = await Bun.file("/tmp/catalog.json").json(); const entry = catalog.entries.find((c) => c.name === "herdr/herdr-core-linux-" + arch); const match = entry && typeof entry.value === "string" ? /^([^@\s]+)@sha256:([a-f0-9]{64})$/.exec(entry.value) : null; if (!match) throw new Error("Missing or invalid herdr-core catalog entry for " + arch); console.log(match[1] + " " + match[2]);' "${hc_arch}"); \
    curl -fsSL "https://releases.herdr.dev/core/${hc_version}/herdr-core-linux-${hc_arch}.tar.gz" -o /tmp/herdr-core.tar.gz; \
    printf '%s  /tmp/herdr-core.tar.gz\n' "${hc_sha}" | sha256sum -c -; \
    tar -xzf /tmp/herdr-core.tar.gz -C /tmp herdr-core; \
    mv /tmp/herdr-core /usr/local/bin/hc; \
    chmod 0755 /usr/local/bin/hc; \
    rm -f /tmp/herdr-core.tar.gz; \
    hc --version
COPY --from=prod-deps --exclude=package.json --exclude=bun.lock --exclude=bunfig.toml --exclude=patches /app/ /app/
COPY --parents \
  tsconfig.base.json \
  packages/agents \
  packages/agent-identity \
  packages/config \
  packages/console-server \
  packages/bugsink-config \
  packages/feature-flags \
  packages/s3-signed-request \
  ./
# Bake Prisma's migration engines into the production tree as root so uid 1000
# only reads them at runtime. Keep CLI per-run state out of the layer.
RUN cd packages/agents && CHECKPOINT_DISABLE=1 bunx --no-install --trust prisma generate \
 && rm -rf "$HOME/.cache/checkpoint-nodejs" "$HOME/.config/prisma-nodejs"
WORKDIR /app/packages/agents
# The Bugsink release; declared after the build steps so it never busts caches.
ARG VERSION=dev
ENV VERSION=${VERSION}
ENV NODE_ENV=production HOME=/tmp
# The Prisma CLI runs at container start (migrations); keep its update-check
# telemetry (checkpoint.prisma.io) off so it never attempts denied egress.
ENV CHECKPOINT_DISABLE=1
LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"
EXPOSE 7460
USER 1000:1000
CMD ["bun", "src/index.ts"]

FROM runtime AS smoke
COPY ci/scripts/images/smoke-app-in-image.ts /app/ci/scripts/images/smoke-app-in-image.ts
ARG SMOKE_TARGET=agents
ENV CI_IMAGE_SMOKE_TARGET=${SMOKE_TARGET}
RUN hc --version && bunx --no-install prisma --version && bun /app/ci/scripts/images/smoke-app-in-image.ts

FROM runtime AS image
