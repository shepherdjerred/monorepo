# syntax=docker/dockerfile:1-labs@sha256:36366b12c1dffb228bb25e9feffb73707b93388f084f4927d2b7686dba29e76a
FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS base
WORKDIR /app

FROM base AS native-tools
SHELL ["/bin/bash", "-o", "pipefail", "-c"]
ARG TARGETARCH
RUN --mount=type=bind,source=packages/version-catalog/src/catalog.json,target=/tmp/catalog.json \
    set -eu; \
    case "${TARGETARCH:-$(dpkg --print-architecture)}" in \
      amd64) hc_arch="x86_64" ;; \
      arm64) hc_arch="aarch64" ;; \
      *) echo "Unsupported TARGETARCH: ${TARGETARCH:-unknown}" >&2; exit 1 ;; \
    esac; \
    read -r hc_version hc_sha < <(bun -e 'const arch = process.argv[1]; const catalog = await Bun.file("/tmp/catalog.json").json(); const entry = catalog.entries.find((c) => c.name === "herdr/herdr-core-linux-" + arch); const match = entry && typeof entry.value === "string" ? /^([^@\s]+)@sha256:([a-f0-9]{64})$/.exec(entry.value) : null; if (!match) throw new Error("Missing or invalid herdr-core catalog entry for " + arch); console.log(match[1] + " " + match[2]);' "${hc_arch}"); \
    bun -e 'const [version, arch] = process.argv.slice(1); const res = await fetch("https://releases.herdr.dev/core/" + version + "/herdr-core-linux-" + arch + ".tar.gz"); if (!res.ok) throw new Error("herdr-core download failed: HTTP " + res.status); await Bun.write("/tmp/herdr-core.tar.gz", new Uint8Array(await res.arrayBuffer()));' "${hc_version}" "${hc_arch}"; \
    printf '%s  /tmp/herdr-core.tar.gz\n' "${hc_sha}" | sha256sum -c -; \
    tar -xzf /tmp/herdr-core.tar.gz -C /tmp herdr-core; \
    mv /tmp/herdr-core /usr/local/bin/hc; \
    chmod 0755 /usr/local/bin/hc; \
    rm -f /tmp/herdr-core.tar.gz; \
    hc --version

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

FROM base AS deps
COPY --parents bunfig.toml ./
COPY --from=manifests /closure/install/ ./
RUN bun install --frozen-lockfile --filter '@shepherdjerred/agents'
COPY --from=manifests /closure/workspaces/ ./

FROM deps AS build
COPY --parents \
  tsconfig.base.json \
  packages/agents \
  packages/agent-identity \
  packages/config \
  packages/console-server \
  packages/errors-config \
  packages/feature-flags \
  packages/prisma-migrator \
  packages/s3-signed-request \
  ./
RUN cd packages/agents && CHECKPOINT_DISABLE=1 bun run generate
RUN bun build --compile --aot --outfile=/out/agents packages/agents/src/index.ts

FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS runtime
SHELL ["/bin/bash", "-o", "pipefail", "-c"]
# apt-snapshot.sh pins every package to one dated archive.
# hadolint ignore=DL3008
RUN --mount=type=bind,source=ci/scripts/apt-snapshot.sh,target=/tmp/apt-snapshot.sh \
    bash /tmp/apt-snapshot.sh && apt-get update -qq \
 && apt-get install -y -qq --no-install-recommends ca-certificates curl netcat-openbsd openssh-client \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --gid 1000 agents \
 && useradd --uid 1000 --gid agents --home-dir /tmp --no-create-home --shell /usr/sbin/nologin agents
COPY --from=native-tools /usr/local/bin/hc /usr/local/bin/hc
COPY --from=build /out/agents /usr/local/bin/agents
COPY --from=build /app/packages/agents/prisma/migrations/ /usr/share/agents/prisma/migrations/
RUN <<'BUILD'
cat > /usr/local/bin/agents-smoke <<'SMOKE'
#!/bin/sh
set -eu
getent passwd "$(id -u)" >/dev/null
# Check OpenSSH user lookup without opening a connection.
ssh -G -F /dev/null localhost >/dev/null
hc --version
exec /usr/local/bin/agents --smoke
SMOKE
chmod 0755 /usr/local/bin/agents-smoke
BUILD
# The Bugsink release; declared after the build steps so it never busts caches.
ARG VERSION=dev
ENV VERSION=${VERSION} \
    NODE_ENV=production \
    HOME=/tmp \
    AGENTS_MIGRATIONS_DIR=/usr/share/agents/prisma/migrations
LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"
EXPOSE 7460
USER 1000:1000
CMD ["/usr/local/bin/agents"]

FROM runtime AS smoke
RUN /usr/local/bin/agents-smoke

FROM runtime AS image
