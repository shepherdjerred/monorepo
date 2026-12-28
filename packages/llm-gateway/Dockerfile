# syntax=docker/dockerfile:1-labs@sha256:36366b12c1dffb228bb25e9feffb73707b93388f084f4927d2b7686dba29e76a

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
WORKDIR /src/packages/llm-gateway
COPY packages/errors-rust /src/packages/errors-rust
COPY packages/llm-gateway/Cargo.toml packages/llm-gateway/Cargo.lock ./
COPY packages/llm-gateway/migrations ./migrations
COPY packages/llm-gateway/src ./src
RUN --mount=type=cache,id=cargo-registry,target=/usr/local/cargo/registry,sharing=locked \
    --mount=type=cache,id=cargo-git,target=/usr/local/cargo/git,sharing=locked \
    --mount=type=cache,id=sccache-rust,target=/var/cache/sccache,sharing=shared \
    cargo build --release --locked --bin llm-gateway \
    && sccache --show-stats

FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS runtime
COPY --from=rust-build /src/packages/llm-gateway/target/release/llm-gateway /usr/local/bin/llm-gateway
COPY --from=rust-build /etc/ssl/certs/ /etc/ssl/certs/
COPY packages/llm-models/src/catalog.json /etc/llm-gateway/catalog.json
ARG VERSION=dev
# glibc keeps freed memory for each arena, and has up to eight for each core of the node.
# It keeps more with several workers, which a higher CPU limit would otherwise bring.
ENV VERSION=${VERSION} \
    PORT=7480 \
    PROXY_PORT=8080 \
    CATALOG_PATH=/etc/llm-gateway/catalog.json \
    MALLOC_ARENA_MAX=2 \
    TOKIO_WORKER_THREADS=1 \
    HOME=/tmp
LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"
EXPOSE 7480 8080
USER 1000:1000
CMD ["/usr/local/bin/llm-gateway"]

FROM runtime AS smoke
RUN /usr/local/bin/llm-gateway --smoke

FROM runtime AS image
