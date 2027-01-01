# syntax=docker/dockerfile:1-labs@sha256:36366b12c1dffb228bb25e9feffb73707b93388f084f4927d2b7686dba29e76a
# CI toolchain image — baked from the repo's .mise.toml so agents run the
# EXACT tool versions developers run. Rebuilt every main build via registry
# cache (near-free when unchanged); the toolchain layers invalidate on
# .mise.toml changes.

ARG SWIFTLINT_BUILDER_IMAGE=docker.io/library/swift:6.4.3-jammy@sha256:a76121ceda0315af40b7c15e71a8447248a318787b0d8b41b212a2812279542f

# Build against Jammy's older libc. The upstream 0.65.1 Linux executable
# requires GLIBC_2.38 and cannot execute on our Bookworm image (GLIBC_2.36).
# The compiler stays in this stage; only its declared runtime libraries leave it.
FROM ${SWIFTLINT_BUILDER_IMAGE} AS swiftlint-builder
ARG SWIFTLINT_BUILDER_IMAGE
WORKDIR /swiftlint-source
COPY ci/scripts/swiftlint/pins.json /swiftlint-input/pins.json
COPY ci/scripts/swiftlint/extract-source.py /swiftlint-input/extract-source.py
COPY ci/scripts/swiftlint/producer.py /swiftlint-input/producer.py
RUN python3 /swiftlint-input/producer.py prepare-source \
    && python3 /swiftlint-input/producer.py compile-source
COPY ci/scripts/swiftlint/runtime-libraries.txt /swiftlint-input/runtime-libraries.txt
RUN set -eu; \
    mkdir -p /swiftlint-output/opt/swiftlint/bin /swiftlint-output/opt/swiftlint/lib /swiftlint-output/opt/swiftlint/licenses; \
    cp .build/release/swiftlint /swiftlint-output/opt/swiftlint/bin/swiftlint; \
    cp -L /usr/bin/swift-format /swiftlint-output/opt/swiftlint/bin/swift-format; \
    cp LICENSE /swiftlint-output/opt/swiftlint/licenses/SwiftLint-LICENSE; \
    cp /swiftlint-input/licenses/* /swiftlint-output/opt/swiftlint/licenses/; \
    while IFS= read -r runtime_library; do \
      cp -L "$runtime_library" /swiftlint-output/opt/swiftlint/lib/; \
    done < /swiftlint-input/runtime-libraries.txt
# Fail here, naming the missing lines, when the binary or a shipped library links
# a Swift toolchain library that runtime-libraries.txt does not copy.
COPY ci/scripts/swiftlint/verify-runtime-libraries.py /swiftlint-input/verify-runtime-libraries.py
RUN python3 /swiftlint-input/verify-runtime-libraries.py /swiftlint-output/opt/swiftlint /usr/lib/swift \
    && python3 /swiftlint-input/producer.py collect-licenses

FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e AS swiftlint-runtime
# hadolint ignore=DL3008
RUN --mount=type=bind,source=ci/scripts/apt-snapshot.sh,target=/tmp/apt-snapshot.sh \
    bash /tmp/apt-snapshot.sh && apt-get update -qq && apt-get install -y -qq --no-install-recommends \
    ca-certificates libcurl4 libxml2 libstdc++6 libgcc-s1 libatomic1 \
    zlib1g libtinfo6 libedit2 libsqlite3-0 libz3-4 python3 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=swiftlint-builder /swiftlint-output/ /
COPY ci/scripts/swiftlint/producer.py /swiftlint-input/producer.py
COPY ci/scripts/swiftlint/runtime.sh /opt/swiftlint/swiftlint
# The builder's own swift-format needs only the libraries SwiftLint ships.
COPY ci/scripts/swiftlint/runtime.sh /opt/swiftlint/swift-format
COPY ci/scripts/swiftlint/pins.json ci/scripts/swiftlint/verify-capabilities.sh ci/scripts/swiftlint/verify-swift-format.sh /opt/swiftlint/contract/
COPY packages/swift-config/.swiftlint.base.yml /opt/swiftlint/contract/
RUN chmod 755 /opt/swiftlint/swiftlint /opt/swiftlint/swift-format \
    && ln -s /opt/swiftlint/swiftlint /opt/swiftlint/swift-format /usr/local/bin/ \
    && python3 /swiftlint-input/producer.py verify-runtime-dependencies \
    && version="$(python3 -c 'import json; print(json.load(open("/opt/swiftlint/contract/pins.json"))["version"])')" \
    && bash /opt/swiftlint/contract/verify-capabilities.sh /usr/local/bin/swiftlint /opt/swiftlint/contract/.swiftlint.base.yml "$version" \
    && bash /opt/swiftlint/contract/verify-swift-format.sh /usr/local/bin/swift-format /opt/swiftlint/contract/pins.json
RUN python3 /swiftlint-input/producer.py export-runtime

FROM scratch AS swiftlint-export
COPY --from=swiftlint-runtime /runtime.tar.gz /runtime.tar.gz.sha256 /runtime.manifest.json /

FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e AS base

# Fail-fast shell for every RUN: a failing producer in a pipeline (curl | sh,
# printf | sha256sum) must fail the build, not be masked by the consumer.
SHELL ["/bin/bash", "-o", "pipefail", "-c"]

# apt-snapshot.sh pins every package to one dated archive.
# hadolint ignore=DL3008
RUN --mount=type=bind,source=ci/scripts/apt-snapshot.sh,target=/tmp/apt-snapshot.sh \
    bash /tmp/apt-snapshot.sh && apt-get update -qq && apt-get install -y -qq --no-install-recommends \
    ca-certificates curl git minisign unzip xz-utils zstd python3 ripgrep rsync \
    build-essential pkg-config libssl-dev libxml2 libicu72 libcurl4 libatomic1 \
    libtinfo6 libedit2 libsqlite3-0 libz3-4 util-linux ffmpeg procps \
    && flock --version \
    && ffmpeg -version && ffprobe -version \
    && command -v ps \
    && rm -rf /var/lib/apt/lists/*
# BuildKit can still reach the plain-HTTP mirrors above, but Woodpecker step
# pods egress only on TCP 443. Switch apt to HTTPS now that ca-certificates is
# installed, and prove the switched sources resolve before the image ships.
RUN --mount=type=bind,source=ci/scripts/apt-https.sh,target=/tmp/apt-https.sh \
    bash /tmp/apt-https.sh \
    && apt-get update -qq \
    && rm -rf /var/lib/apt/lists/*

# Docker CLI + buildx for image-build steps (BuildKit runs in-pod)
COPY --from=docker:29-cli@sha256:4e60c31615e83523afbb59773b25d055c0da9edcd5f80a4c6a6eebad49de1a25 /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker/buildx-bin:0.39.1@sha256:65035f720fc63f266620394a62edcde2318b3611ceb50b77af984578d011a0d6 /buildx /usr/local/lib/docker/cli-plugins/docker-buildx

# Full configured SwiftLint and swift-format, without the compiler toolchain.
COPY --from=swiftlint-runtime /opt/swiftlint /opt/swiftlint
RUN ln -s /opt/swiftlint/swiftlint /opt/swiftlint/swift-format /usr/local/bin/

# mise, pinned to the portable musl release assets; tools come from the
# repo's .mise.toml. Verify the release's signed checksum manifest so Renovate
# only needs to update the version and cannot leave architecture checksums stale.
# renovate: datasource=github-releases depName=jdx/mise
ARG MISE_VERSION=v2026.12.19
ARG MISE_MINISIGN_PUBLIC_KEY=RWTC3g8W3z4RZK3V3qv7fa1QY4JEWyBtqIHW+85QlJpZc5yG+uNYNBSZ
ARG TARGETARCH
ENV MISE_DATA_DIR=/opt/mise \
    PATH="/opt/mise/shims:/root/.local/bin:${PATH}"
RUN case "${TARGETARCH}" in \
        amd64) mise_arch=x64 ;; \
        arm64) mise_arch=arm64 ;; \
        *) echo "unsupported architecture: ${TARGETARCH}" >&2; exit 1 ;; \
    esac \
    && mise_asset="mise-${MISE_VERSION}-linux-${mise_arch}-musl.tar.xz" \
    && curl -fsSL "https://github.com/jdx/mise/releases/download/${MISE_VERSION}/${mise_asset}" -o "/tmp/${mise_asset}" \
    && curl -fsSL "https://github.com/jdx/mise/releases/download/${MISE_VERSION}/SHASUMS256.txt" -o /tmp/SHASUMS256.txt \
    && curl -fsSL "https://github.com/jdx/mise/releases/download/${MISE_VERSION}/SHASUMS256.txt.minisig" -o /tmp/SHASUMS256.txt.minisig \
    && minisign -V -P "${MISE_MINISIGN_PUBLIC_KEY}" -m /tmp/SHASUMS256.txt -x /tmp/SHASUMS256.txt.minisig \
    && cd /tmp \
    && checksum_line="$(grep -F "  ./${mise_asset}" SHASUMS256.txt)" \
    && printf '%s\n' "${checksum_line}" | sha256sum -c - \
    && tar -xJf "${mise_asset}" -C /usr/local/bin --strip-components=2 mise/bin/mise \
    && rm "${mise_asset}" SHASUMS256.txt SHASUMS256.txt.minisig \
    && mise --version

COPY .mise.toml mise.lock /workspace/
WORKDIR /workspace
# mise installs the URLs and checksums mise.lock records; --locked fails rather
# than resolving a tool the lockfile does not cover. The download credential
# is available only to this build step and is never stored in an image layer.
RUN --mount=type=secret,id=github-download-token,env=GITHUB_TOKEN,required=true \
    mise trust .mise.toml && mise install --locked && mise reshim \
    && ln -sf "$(mise which gh)" /usr/local/bin/gh \
    && gh --version \
    && ln -sf "$(mise which 7zz)" /usr/local/bin/7zz \
    && 7zz i

# uv/uvx for the python checks (ruff via uvx, pyright bootstraps a venv)
COPY --from=ghcr.io/astral-sh/uv:0.13.13@sha256:b22461f453ec935bce4a4c3f81f6a0b108868936a28d19ba268187a561bb27af /uv /uvx /usr/local/bin/

# PowerShell and PSScriptAnalyzer for PowerShell lint, format, strict-mode, and
# chezmoi template checks. Assets are SHA-256 verified and installed into shared
# system paths so non-root CI users can run them without network access.
ARG PWSH_VERSION=7.7.0
ARG PWSH_AMD64_SHA256=c89d9c682d2c403dfe726f3df948e359675235a5bd6fab535776de69729ca0cb
ARG PWSH_ARM64_SHA256=e59c89776eaa59790d44b3edd14277435225ab08b6e7603763101b89de83d935
ARG PSSCRIPTANALYZER_VERSION=1.25.0
ARG PSSCRIPTANALYZER_SHA256=14e634c828eb98efb9f40b2918ba90f139ed5eccdf663a2a747736d996995d60
RUN case "${TARGETARCH}" in \
        amd64) pwsh_arch=x64; pwsh_sha256="${PWSH_AMD64_SHA256}" ;; \
        arm64) pwsh_arch=arm64; pwsh_sha256="${PWSH_ARM64_SHA256}" ;; \
        *) echo "unsupported architecture: ${TARGETARCH}" >&2; exit 1 ;; \
    esac \
    && pwsh_asset="powershell-${PWSH_VERSION}-linux-${pwsh_arch}.tar.gz" \
    && curl -fsSL "https://github.com/PowerShell/PowerShell/releases/download/v${PWSH_VERSION}/${pwsh_asset}" -o "/tmp/${pwsh_asset}" \
    && printf '%s  %s\n' "${pwsh_sha256}" "/tmp/${pwsh_asset}" | sha256sum -c - \
    && mkdir -p /opt/microsoft/powershell/7 \
    && tar -xzf "/tmp/${pwsh_asset}" -C /opt/microsoft/powershell/7 \
    && chmod 0755 /opt/microsoft/powershell/7/pwsh \
    && chmod -R a+rX /opt/microsoft/powershell/7 \
    && ln -sf /opt/microsoft/powershell/7/pwsh /usr/local/bin/pwsh \
    && rm "/tmp/${pwsh_asset}" \
    && psa_asset="PSScriptAnalyzer.${PSSCRIPTANALYZER_VERSION}.nupkg" \
    && curl -fsSL "https://github.com/PowerShell/PSScriptAnalyzer/releases/download/${PSSCRIPTANALYZER_VERSION}/${psa_asset}" -o "/tmp/${psa_asset}" \
    && printf '%s  %s\n' "${PSSCRIPTANALYZER_SHA256}" "/tmp/${psa_asset}" | sha256sum -c - \
    && psa_dir="/usr/local/share/powershell/Modules/PSScriptAnalyzer/${PSSCRIPTANALYZER_VERSION}" \
    && mkdir -p "${psa_dir}" \
    && unzip -q "/tmp/${psa_asset}" -d "${psa_dir}" \
    && rm -rf "${psa_dir}/_rels" "${psa_dir}/package" "${psa_dir}/[Content_Types].xml" "${psa_dir}/PSScriptAnalyzer.nuspec" "/tmp/${psa_asset}" \
    && chmod -R a+rX /usr/local/share/powershell \
    && pwsh --version \
    && pwsh -NoProfile -NonInteractive -Command "Import-Module PSScriptAnalyzer -RequiredVersion ${PSSCRIPTANALYZER_VERSION} -ErrorAction Stop; (Get-Module PSScriptAnalyzer).Version.ToString()"

# The bun download cache is NOT baked into this image anymore. The old
# bun-cache-warm stage added ~1 GiB compressed that re-pushed/re-pulled on
# every lockfile change; CI pods now share a persistent node-local cache
# volume instead (woodpecker-bun-cache PVC, mounted by the generated
# pipeline's Kubernetes backend options). The pipeline points
# BUN_INSTALL_CACHE_DIR at the
# mount's data subdirectory. Every install holds a shared lock while the
# threshold-based collector takes the exclusive lock before clearing the
# cache. The shared cache stays warm across builds without living in the image;
# if it's absent, Bun degrades gracefully to network fetches.

CMD ["bash"]

# Lightweight deterministic toolchain smoke check (`--target smoke`).
FROM base AS smoke
RUN set -eu \
    && bun --version \
    && mise --version \
    && node --version \
    && rg --version \
    && gh --version \
    && uv --version \
    && pwsh --version \
    && swiftlint version \
    && swift-format --version \
    && docker --version \
    && docker buildx version \
    && gitleaks version \
    && ruff --version \
    && shellcheck --version \
    && hadolint --version \
    && go version \
    && rustc --version \
    && ffmpeg -version >/dev/null

# Keep the default build identical to the ordinary base target.
FROM base AS final
