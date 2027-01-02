# syntax=docker/dockerfile:1-labs@sha256:36366b12c1dffb228bb25e9feffb73707b93388f084f4927d2b7686dba29e76a
FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS base
WORKDIR /app

# ── manifests: the install closure's manifests and projected lockfile ───────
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
  '@shepherdjerred/ci-cache'

FROM base AS deps
COPY --parents bunfig.toml ./
COPY --from=manifests /closure/install/ ./
RUN bun install --frozen-lockfile --filter '@shepherdjerred/ci-cache'
COPY --from=manifests /closure/workspaces/ ./

FROM deps AS client-build
# Keep the bundle identical on a release-only rebuild. The server supplies
# its VERSION when it serves the console HTML.
COPY --parents \
  tsconfig.base.json \
  packages/ci-cache/package.json \
  packages/ci-cache/tsconfig.json \
  packages/ci-cache/vite.config.ts \
  packages/ci-cache/index.html \
  packages/ci-cache/client \
  packages/console-client \
  packages/errors-config \
  packages/console-ui \
  packages/loaded \
  packages/ops-model \
  ./
RUN cd packages/ci-cache && bunx vite build

# ── rust-toolchain: checksum-verified mozilla/sccache for amd64 & arm64 ─────
FROM rust:1.100.1-bookworm@sha256:ee8a3230f0354f37138a93947f3e75893448215e160623e125340aa2da114b1d AS rust-toolchain
SHELL ["/bin/bash", "-o", "pipefail", "-c"]
ARG TARGETARCH
# renovate: datasource=github-releases depName=mozilla/sccache
ARG SCCACHE_VERSION=0.23.0
ARG SCCACHE_SHA256_AMD64=14a7dbbc66390341a5107c442d01e2c79b384d9730eaa5e480c7fbb75133fecb
ARG SCCACHE_SHA256_ARM64=1fbb6f1e11cd2ffff123b448c45d4b436f79f308a7134a9f1bfb3f1138109007
RUN set -eu; \
    arch="${TARGETARCH:-$(dpkg --print-architecture)}"; \
    case "$arch" in \
      amd64) triple="x86_64-unknown-linux-musl"; sha256="${SCCACHE_SHA256_AMD64}" ;; \
      arm64) triple="aarch64-unknown-linux-musl"; sha256="${SCCACHE_SHA256_ARM64}" ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    archive="sccache-v${SCCACHE_VERSION}-${triple}.tar.gz"; \
    curl -fsSL --retry 5 --retry-all-errors --retry-delay 2 \
      "https://github.com/mozilla/sccache/releases/download/v${SCCACHE_VERSION}/${archive}" \
      -o "/tmp/${archive}"; \
    echo "${sha256}  /tmp/${archive}" | sha256sum -c -; \
    tar -xzf "/tmp/${archive}" -C /tmp; \
    install -D -m 0755 "/tmp/sccache-v${SCCACHE_VERSION}-${triple}/sccache" /usr/local/bin/sccache; \
    rm -rf "/tmp/${archive}" "/tmp/sccache-v${SCCACHE_VERSION}-${triple}"
ENV RUSTC_WRAPPER=/usr/local/bin/sccache \
    CC="/usr/local/bin/sccache cc" \
    CXX="/usr/local/bin/sccache c++" \
    CARGO_INCREMENTAL=0 \
    SCCACHE_DIR=/var/cache/sccache

FROM rust-toolchain AS rust-build
WORKDIR /src/packages/ci-cache
COPY packages/errors-rust /src/packages/errors-rust
COPY packages/otel-rust /src/packages/otel-rust
COPY packages/ci-cache/Cargo.toml packages/ci-cache/Cargo.lock ./
COPY packages/ci-cache/src ./src
RUN --mount=type=cache,id=cargo-registry,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,id=cargo-git,target=/usr/local/cargo/git,sharing=locked \
    --mount=type=cache,id=sccache-rust,target=/var/cache/sccache,sharing=shared \
    cargo build --release --locked --bin ci-cache \
    && sccache --show-stats

FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS runtime
COPY --from=rust-build /src/packages/ci-cache/target/release/ci-cache /usr/local/bin/ci-cache
COPY --from=rust-build /etc/ssl/certs/ /etc/ssl/certs/
COPY --from=client-build /app/packages/ci-cache/dist/client /usr/share/ci-cache/client
ARG VERSION=dev
ENV VERSION=${VERSION} \
    CI_CACHE_STATIC_DIR=/usr/share/ci-cache/client \
    CI_CACHE_DATA_DIR=/var/cache/ci-cache \
    PORT=7380 \
    HOME=/tmp
LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"
EXPOSE 7380
USER 1000:1000
CMD ["/usr/local/bin/ci-cache"]

FROM runtime AS smoke
RUN /usr/local/bin/ci-cache --smoke

FROM runtime AS image
