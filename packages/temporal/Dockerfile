# syntax=docker/dockerfile:1-labs@sha256:36366b12c1dffb228bb25e9feffb73707b93388f084f4927d2b7686dba29e76a
# temporal-worker image. Build context is REPO ROOT (`bun run docker:build`).
# Bakes in operator CLIs (gh, kubectl, talosctl, tofu, argocd, velero,
# woodpecker-cli, temporal, gcx, toolkit) and Kometa, uv, Trivy (verified by
# scripts/smoke.ts). Multi-stage: deps (dev-inclusive) -> prod-deps -> runtime
# (COPY-only app layers). Every download is arch-guarded for amd64 and arm64.
FROM public.ecr.aws/aws-cli/aws-cli:2.43.6@sha256:79f6b42c51f4a3666db5f387a68c997e68910d2f1224183381cf6f39e947bbb9 AS aws-cli
FROM node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214 AS renovate-node
FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8 AS base
WORKDIR /app

# ── manifests: the install closure's manifests and projected lockfile ───────
# Cache installs on the projected closure. Restore full workspace manifests
# afterward so build scripts can change without invalidating the install.
FROM base AS manifests
COPY --parents \
  package.json bun.lock patches/ scripts/package.json \
  packages/*/package.json packages/*/packages/*/package.json \
  packages/docs/wiki/package.json \
  packages/homelab/images/caddy-s3proxy/plugin/package.json packages/homelab/src/cdk8s/package.json \
  packages/homelab/src/helm-types/package.json packages/homelab/src/talos/seccomp/package.json \
  /workspace/
COPY --parents \
  ci/scripts/images/workspace-manifests.ts \
  ci/scripts/images/install-projection/install-projection.ts \
  ci/scripts/selectors/select-image-targets-workspaces.ts \
  packages/ops-model/src/images/image-selection-lockfile.ts \
  /tools/
RUN bun /tools/ci/scripts/images/workspace-manifests.ts /workspace /closure \
  '@shepherdjerred/temporal' '@homelab/cdk8s' '@shepherdjerred/toolkit'

# ── deps: full install (dev deps) — feeds the artifact builds below ─────────
FROM base AS deps
COPY --parents bunfig.toml ./
COPY --from=manifests /closure/install/ ./
RUN XDG_CACHE_HOME=/out/renovate-cache bun install --frozen-lockfile \
  --filter '@shepherdjerred/temporal' \
  --filter '@homelab/cdk8s' \
  --filter '@shepherdjerred/toolkit'
COPY --from=manifests /closure/workspaces/ ./

# Seed Temporal's time-skipping server on renovate-node (has libatomic1 for Node 26) with deps CA certs.
FROM renovate-node AS renovate-test-server
COPY --from=deps /etc/ssl/certs /etc/ssl/certs
COPY --from=deps /app /app
WORKDIR /app/packages/temporal
RUN mkdir -p /out/temporal-test-server && TMPDIR=/out/temporal-test-server node --input-type=module -e 'import { TestWorkflowEnvironment } from "@temporalio/testing"; const environment = await TestWorkflowEnvironment.createTimeSkipping(); await environment.teardown();' \
    && test -x "$(find /out/temporal-test-server -type f -name 'temporal-test-server-sdk-typescript-*')"

# ── build: Git-ignored shared dist artifacts and the Argo CD bundle ──────────
FROM deps AS build
COPY --parents \
  tsconfig.base.json \
  packages/homelab \
  scripts/lib \
  packages/ops-model \
  packages/glitter-context packages/s3-signed-request \
  packages/home-assistant \
  packages/llm-models \
  ./
# Home Assistant is published with a dist-based export. Build it in the
# artifact stage so the runtime image does not resolve the workspace link to a
# source package with no gitignored dist directory.
RUN cd packages/home-assistant && bun run build
# llm-models' package `main`/`exports` resolve to a gitignored `dist/`, so a
# consumer that imports it (temporal's LLM cost accounting) crashes at
# startup with `Cannot find module '@shepherdjerred/llm-models'` unless the
# catalog is compiled first. (home-assistant and llm-observability export their
# `src/` directly and need no build.)
RUN cd packages/llm-models && bun run build
# Glitter context also exports gitignored dist files. Its build validates and
# bundles the language-neutral JSON before Temporal imports it at startup.
RUN cd packages/glitter-context && bun run build
RUN bun build packages/homelab/scripts/argocd/argocd.ts --target=bun --outfile=packages/temporal/dist/delivery-argocd.js

# ── workflow-bundles: prebuilt Temporal workflow webpack bundles ────────────
FROM build AS workflow-bundles
COPY --parents \
  packages/temporal packages/media packages/temporal-observability packages/better-skill-capped-manifest \
  packages/the-storm/package.json packages/the-storm/promotion/ packages/the-storm/tools/changelogs/ \
  packages/the-storm/server/owned/plugins/TheStorm/plot-reconcile.json \
  packages/the-storm/server/owned/plugins/TheStorm/fountain-reconcile.json \
  packages/the-storm/server/owned/plugins/TheStorm/rwf-archive.json \
  packages/the-storm/server/owned/plugins/TheStorm/seasonal.yml packages/the-storm/server/owned/plugins/TheStorm/updates.json \
  packages/delivery/src/shared packages/delivery/src/domain/error.ts \
  packages/delivery/src/infrastructure/artifact-stores/oci-registry.ts \
  packages/config packages/errors-config packages/text packages/feature-flags packages/code-review \
  packages/llm-observability packages/agent-identity packages/s3-signed-request \
  packages/llm-policy packages/llm-runtime packages/ops-clients \
  packages/scout-for-lol/packages/domain packages/scout-for-lol/packages/temporal \
  packages/analytics/src/shared packages/incidents/src/shared packages/console-server/src \
  packages/mail/src/sender packages/mail/src/shared ./
RUN cd packages/temporal && bun run scripts/homelab/ensure-ha-schema.ts && bun run build:workflow-bundles \
    && case "$(dpkg --print-architecture)" in amd64) keep=x86_64-unknown-linux-gnu ;; arm64) keep=aarch64-unknown-linux-gnu ;; *) echo "Unsupported arch" >&2; exit 1 ;; esac \
    && for d in /app/node_modules/.bun/@temporalio+core-bridge*/node_modules/@temporalio/core-bridge/releases/*; do [ "$(basename "$d")" = "$keep" ] || rm -rf "$d"; done \
    && mkdir -p /out && bun build --compile --aot --outfile=/out/temporal-workflow-worker src/workflow-worker-aot.ts && chmod +x /out/temporal-workflow-worker

# ── media-generate: the Prisma client and sealed verifier engine cache ───────
FROM deps AS media-generate
COPY --parents tsconfig.base.json packages/media ./
# Media activities use the generated Prisma client, including on Node workers.
# Retain Prisma's versioned engine and checksum for the sealed verifier.
RUN cd packages/media \
    && XDG_CACHE_HOME=/out/renovate-cache bun run generate \
    && test -n "$(find /out/renovate-cache/prisma -type f -name schema-engine.sha256 -print -quit)"

# ── worker-aot: AOT-compiled binary for activity workers and gateway ────────
FROM workflow-bundles AS worker-aot
COPY --from=media-generate /app/packages/media/generated packages/media/generated
COPY --parents packages/alert-dashboard/src/shared/trpc-contract.ts packages/feeds/src/shared/trpc-contract.ts packages/flags/src packages/tracker/src/shared/contract.ts ./
RUN cd /app && mkdir -p /out \
    && bun build --compile --aot --outfile=/out/temporal-worker packages/temporal/src/worker.ts \
    && chmod +x /out/temporal-worker
# ── toolkit-build: the compiled CLI, keyed on its source closure ────────────
# Workspace manifests are in deps. Keep the bundle independent of Temporal
# sources. ffmpeg-static is a native shim and stays external.
FROM deps AS toolkit-build
COPY --parents \
  tsconfig.base.json \
  packages/toolkit \
  packages/agent-identity packages/errors-config \
  packages/code-review \
  packages/config packages/discord-user-gateway \
  packages/feature-flags packages/home-assistant \
  packages/llm-models packages/llm-policy \
  packages/ops-clients \
  packages/ops-model \
  packages/analytics/src/shared \
  packages/artifacts/src/shared packages/browser/src \
  packages/console-server/src \
  packages/delivery/src/shared \
  packages/errors/src/shared \
  packages/experiments/src/contract.ts \
  packages/incidents/src/shared \
  packages/security/src/shared \
  packages/tracker/src/shared \
  packages/unix-socket-daemon/src \
  packages/mc-harness/src/protocol \
  packages/mc-build/src/registry/lighting.ts \
  packages/scout-for-lol/tsconfig.base.json \
  packages/scout-for-lol/packages/domain \
  packages/scout-for-lol/packages/data \
  packages/version-catalog/package.json \
  packages/version-catalog/src \
  ./
RUN bun run --cwd packages/discord-user-gateway build && cd packages/toolkit && bun build ./src/index.ts --compile --external ffmpeg-static --outfile=/usr/local/bin/toolkit \
    && chmod +x /usr/local/bin/toolkit \
    && toolkit --version

# ── prod-deps: production-only node_modules, cached on manifests ────────────
FROM base AS prod-deps
COPY --parents bunfig.toml ./
COPY --from=manifests /closure/install/ ./
RUN bun install --frozen-lockfile --production --filter '@shepherdjerred/temporal'
# Bun can skip the .bin links between dependency-cycle members on a cold
# install; complete them so the production tree reproduces.
COPY ci/scripts/images/complete-bin-links.ts /tools/
RUN bun /tools/complete-bin-links.ts node_modules/.bun
COPY --from=manifests /closure/workspaces/ ./
COPY ci/scripts/images/harden-codex-launcher.ts /tools/
RUN bun /tools/harden-codex-launcher.ts /app/packages/temporal /app/node_modules/.bun

# Publish the source-compatible regex engine with its runtime. The SDK stays
# in this build stage; workers execute the bounded protocol without compiling.
FROM base AS media-regex-build
SHELL ["/bin/bash", "-o", "pipefail", "-c"]
# Match the repository SDK pin; checksum pins match the upstream SDK artifacts.
# renovate: datasource=dotnet-version depName=dotnet-sdk
ARG DOTNET_SDK_VERSION=11.0.101
ARG DOTNET_SDK_SHA512_AMD64=295c0ef8402bc44557afca3ec502aae5cff0fd3b0311e3aa617b15b04d5346bec039012c109fc27f116ab4db2b96f3af0846d72b38dfc5fd7d1aa2c0fc2d6c06
ARG DOTNET_SDK_SHA512_ARM64=cb8d2352cd729ecfdbf77df0f4fcd35304913bf4a6ad446c07a83b88190a51ec95a643372deca51e5d5ae24a7e539f347daefb7f8b3a20daf7c84d7d6847de7e
ENV DOTNET_ROOT=/opt/dotnet \
    DOTNET_CLI_TELEMETRY_OPTOUT=1 \
    DOTNET_NOLOGO=1 \
    PATH="/opt/dotnet:${PATH}"
COPY .mise.toml /tmp/media-mise.toml
# apt-snapshot.sh pins every package to one dated archive.
# hadolint ignore=DL3008
RUN --mount=type=bind,source=ci/scripts/apt-snapshot.sh,target=/tmp/apt-snapshot.sh \
    bash /tmp/apt-snapshot.sh && apt-get update -qq \
    && apt-get install -y -qq --no-install-recommends ca-certificates curl libgssapi-krb5-2 libicu76 libssl3t64 libstdc++6 tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && bun -e 'if (Bun.TOML.parse(await Bun.file("/tmp/media-mise.toml").text()).tools.dotnet !== process.env.DOTNET_SDK_VERSION) throw new Error("Media regex SDK must match the repository pin");' \
    && case "$(dpkg --print-architecture)" in \
      amd64) rid=linux-x64; checksum="${DOTNET_SDK_SHA512_AMD64}" ;; \
      arm64) rid=linux-arm64; checksum="${DOTNET_SDK_SHA512_ARM64}" ;; \
      *) echo "Unsupported regex runtime architecture" >&2; exit 1 ;; \
    esac \
    && curl -fsSL "https://builds.dotnet.microsoft.com/dotnet/Sdk/${DOTNET_SDK_VERSION}/dotnet-sdk-${DOTNET_SDK_VERSION}-${rid}.tar.gz" -o /tmp/media-dotnet.tar.gz \
    && printf '%s  %s\n' "$checksum" /tmp/media-dotnet.tar.gz | sha512sum -c - \
    && mkdir -p /opt/dotnet \
    && tar -xzf /tmp/media-dotnet.tar.gz -C /opt/dotnet \
    && rm /tmp/media-dotnet.tar.gz /tmp/media-mise.toml
COPY --parents \
    packages/media/scripts/regex-oracle/*.cs \
    packages/media/scripts/regex-oracle/RegexOracle.csproj \
    packages/media/src/automation/resolved-evidence/regex-protocol.schema.json \
    ./
RUN case "$(dpkg --print-architecture)" in \
      amd64) rid=linux-x64 ;; arm64) rid=linux-arm64 ;; \
      *) echo "Unsupported regex runtime architecture" >&2; exit 1 ;; \
    esac \
    && dotnet publish packages/media/scripts/regex-oracle/RegexOracle.csproj --configuration Release --runtime "$rid" --self-contained true --output /out/media-regex \
    && cp /opt/dotnet/LICENSE.txt /opt/dotnet/ThirdPartyNotices.txt /out/media-regex/

# ── runtime: operator CLIs + COPY-only app layers ───────────────────────────
FROM base AS runtime
COPY --from=renovate-node /usr/local/bin/node /usr/local/bin/node
COPY --from=aws-cli /usr/local/aws-cli /usr/local/aws-cli
COPY --from=ghcr.io/astral-sh/uv:0.13.13@sha256:b22461f453ec935bce4a4c3f81f6a0b108868936a28d19ba268187a561bb27af /uv /uvx /usr/local/bin/
COPY --from=aquasec/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36 /usr/local/bin/trivy /usr/local/bin/trivy
RUN ln -s /usr/local/aws-cli/v2/current/bin/aws /usr/local/bin/aws && aws --version && uv --version && trivy version

# Fail-fast shell for every RUN in this stage: the CLI installs pipe printf
# into sha256sum, and a failed producer must fail the build rather than be
# masked by the consumer.
SHELL ["/bin/bash", "-o", "pipefail", "-c"]

# Pinned operator CLI versions.
# renovate: datasource=github-releases depName=cli/cli
ARG GH_CLI_VERSION=2.108.0
# renovate: datasource=github-releases depName=kubernetes/kubernetes
ARG KUBECTL_VERSION=v1.38.0
ARG KUBECTL_SHA256_AMD64=1926169e7cc6b4db41157ea544fb523ef2bf610602d2685839e5628fea9c6cdd
ARG KUBECTL_SHA256_ARM64=221b7e17e75568a6b65f8c73e8c2db5392784c0083328b83e9c80e603817eee0
# renovate: datasource=github-releases depName=siderolabs/talos
ARG TALOSCTL_VERSION=v1.15.0
ARG TALOSCTL_SHA256_AMD64=609de34d0484df86edd70c75b6718e5de7260f11ca7b55cd68bc629d8fccd8da
ARG TALOSCTL_SHA256_ARM64=039f7b831dabb96a7811d9e7330a974e9cbf16d6e6f81406a54b1a47ec146399
# renovate: datasource=github-releases depName=opentofu/opentofu
ARG TOFU_VERSION=1.13.13
# renovate: datasource=github-releases depName=argoproj/argo-cd
ARG ARGOCD_CLI_VERSION=v3.6.7
# renovate: datasource=github-releases depName=vmware-tanzu/velero
ARG VELERO_CLI_VERSION=v1.19.0
ARG VELERO_CLI_SHA256_AMD64=048d6965f152e9fe3e39e290caa3e8297009eaaa071946ff414417de20281ffe
ARG VELERO_CLI_SHA256_ARM64=bd713bd4f616f47f18f1dad9ee85728e1158a95b213ca21356319401a4a8893e
# renovate: datasource=github-releases depName=woodpecker-ci/woodpecker
ARG WOODPECKER_CLI_VERSION=3.21.0
ARG WOODPECKER_CLI_SHA256_AMD64=47b14c4fe14ade8555519c7b4b8948922d89e4baeb7b23ae7c504e520094f239
ARG WOODPECKER_CLI_SHA256_ARM64=7f44010b207c0c7154c00041cf0a0ae6fc35941fa0a5193e4934b7d3b795df2d
# renovate: datasource=github-tags depName=temporalio/cli
ARG TEMPORAL_CLI_VERSION=1.11.0
# renovate: datasource=github-releases depName=grafana/gcx
ARG GCX_VERSION=1.10.0
ARG GCX_SHA256_AMD64=6d2732e6577a12b24bddb4509365dd67039a2a767e5c5e50eb4e915e4ad193da
ARG GCX_SHA256_ARM64=7c17100897bfea9996305f71a5bcf50eace6a7b9fb3ef900b102dc4defb1e7f3
# lychee tags carry a `lychee-v` prefix, so the pinned value is the full tag.
# renovate: datasource=github-releases depName=lycheeverse/lychee versioning=regex:^lychee-v(?<major>\d+)\.(?<minor>\d+)\.(?<patch>\d+)$
ARG LYCHEE_VERSION=lychee-v0.24.2
# Kometa is cloned at this tag and the build fails unless the clone's HEAD is
# KOMETA_COMMIT and its requirements.txt matches KOMETA_REQUIREMENTS_SHA256.
# renovate: datasource=github-tags depName=Kometa-Team/Kometa extractVersion=^v(?<version>\d+\.\d+\.\d+)$
ARG KOMETA_VERSION=2.5.5
ARG KOMETA_COMMIT=1ec206b4c9dd0e9f9ea7b9e7a4e2e56b349e68d0
ARG KOMETA_REQUIREMENTS_SHA256=ace8f0c4ad181feba2d24536ea21da1619675e841edbbfe09048d3d57cc51f00
# Shared local/CI Postgres pin — keep in lockstep with .mise.toml's
# "github:theseus-rs/postgresql-binaries" entry: the bot-clone backend tests must
# run against the same server binaries here as on dev/CI machines.
# renovate: datasource=github-releases depName=theseus-rs/postgresql-binaries
ARG POSTGRESQL_BINARIES_VERSION=18.7.0

# --- Base system deps: ca-certificates, curl, git, libxml2, and the pod-local agent firewall ---
# libxml2 is for the postgresql-binaries `postgres` server below: only that one
# binary links it (pg_isready and initdb do not, which is why the step's own
# version checks passed while `postgres --version` died on a missing
# libxml2.so.2). Both the x86_64 and aarch64 tarballs need it.
# apt-snapshot.sh pins every package to one dated archive.
# hadolint ignore=DL3008
RUN --mount=type=bind,source=ci/scripts/apt-snapshot.sh,target=/tmp/apt-snapshot.sh set -e; \
    bash /tmp/apt-snapshot.sh; \
    apt-get update -qq; \
    apt-get install -y -qq --no-install-recommends bubblewrap ca-certificates curl ffmpeg fonts-dejavu-core git git-lfs iptables libatomic1 libgssapi-krb5-2 libicu76 libssl3t64 libstdc++6 libxml2 procps socat tini tzdata util-linux xz-utils; chmod 0711 /usr/bin/tini; \
    rm -rf /var/lib/apt/lists/* /var/log/apt/* /var/log/dpkg.log /var/log/alternatives.log /var/cache/ldconfig/aux-cache

# Use the same upstream 7zz artifact as local and CI tests. Debian's 7zip
# package exposes a different command and does not supply this runtime contract.
# Keep the upstream license alongside the binary; the lockfile pins its digest.
COPY mise.lock /tmp/media-tools.lock
RUN set -e; \
    archive_spec="$(bun -e 'const lock = Bun.TOML.parse(await Bun.file("/tmp/media-tools.lock").text()); const platform = process.arch === "arm64" ? "linux-arm64" : process.arch === "x64" ? "linux-x64" : null; if (platform === null) throw new Error("Unsupported archive tool architecture"); const artifact = lock.tools["aqua:ip7z/7zip"][0]["platforms." + platform]; if (typeof artifact?.url !== "string" || !/^sha256:[a-f0-9]{64}$/.test(artifact.checksum)) throw new Error("Archive tool lock entry is missing"); const url = new URL(artifact.url); if (url.protocol !== "https:") throw new Error("Archive tool requires HTTPS"); console.log(url.href + " " + artifact.checksum.slice(7));')"; \
    archive_url="${archive_spec% *}"; \
    archive_checksum="${archive_spec##* }"; \
    curl --fail --silent --show-error --location --retry 5 --retry-delay 1 --retry-connrefused --connect-timeout 30 --max-time 120 "$archive_url" --output /tmp/media-7zip.tar.xz; \
    printf '%s  %s\n' "$archive_checksum" /tmp/media-7zip.tar.xz | sha256sum --check --status \
    && mkdir -p /opt/media-7zip \
    && tar -xJf /tmp/media-7zip.tar.xz -C /opt/media-7zip \
    && ln -s /opt/media-7zip/7zz /usr/local/bin/7zz \
    && 7zz i >/dev/null \
    && rm /tmp/media-7zip.tar.xz /tmp/media-tools.lock

# --- gh CLI (per-arch release tarball, locked via mise.lock) ---
RUN --mount=type=bind,source=mise.lock,target=/tmp/tools.lock \
    --mount=type=bind,source=ci/scripts/images/tools/fetch-mise-locked-tool.ts,target=/tmp/fetch-mise-locked-tool.ts \
    set -e; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in amd64) gharch=amd64 ;; arm64) gharch=arm64 ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; esac; \
    bun /tmp/fetch-mise-locked-tool.ts gh /tmp/gh.tar.gz --expected-version "${GH_CLI_VERSION}"; \
    tar -xzf /tmp/gh.tar.gz -C /usr/local/bin --strip-components=2 "gh_${GH_CLI_VERSION}_linux_${gharch}/bin/gh"; \
    rm /tmp/gh.tar.gz; \
    gh --version

# --- kubectl (per-arch, committed SHA-256 verified) ---
RUN set -e; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in \
      amd64) k8sarch=amd64; sha256="${KUBECTL_SHA256_AMD64}" ;; \
      arm64) k8sarch=arm64; sha256="${KUBECTL_SHA256_ARM64}" ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    curl -fsSL "https://dl.k8s.io/release/${KUBECTL_VERSION}/bin/linux/${k8sarch}/kubectl" -o /usr/local/bin/kubectl; \
    printf '%s  %s\n' "$sha256" /usr/local/bin/kubectl | sha256sum -c -; \
    chmod +x /usr/local/bin/kubectl; \
    kubectl version --client

# --- talosctl (per-arch binary, committed SHA-256 verified) ---
RUN set -e; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in \
      amd64) tarch=amd64; sha256="${TALOSCTL_SHA256_AMD64}" ;; \
      arm64) tarch=arm64; sha256="${TALOSCTL_SHA256_ARM64}" ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    curl -fsSL "https://github.com/siderolabs/talos/releases/download/${TALOSCTL_VERSION}/talosctl-linux-${tarch}" \
      -o /usr/local/bin/talosctl; \
    printf '%s  %s\n' "$sha256" /usr/local/bin/talosctl | sha256sum -c -; \
    chmod +x /usr/local/bin/talosctl; \
    talosctl version --client

# --- OpenTofu (per-arch tarball, locked via mise.lock) ---
RUN --mount=type=bind,source=mise.lock,target=/tmp/tools.lock \
    --mount=type=bind,source=ci/scripts/images/tools/fetch-mise-locked-tool.ts,target=/tmp/fetch-mise-locked-tool.ts \
    set -e; \
    bun /tmp/fetch-mise-locked-tool.ts opentofu /tmp/tofu.tar.gz --expected-version "${TOFU_VERSION}"; \
    tar -xzf /tmp/tofu.tar.gz -C /usr/local/bin tofu; \
    chmod +x /usr/local/bin/tofu; \
    rm /tmp/tofu.tar.gz; \
    tofu version

# --- ArgoCD CLI (per-arch binary, locked via mise.lock) ---
RUN --mount=type=bind,source=mise.lock,target=/tmp/tools.lock \
    --mount=type=bind,source=ci/scripts/images/tools/fetch-mise-locked-tool.ts,target=/tmp/fetch-mise-locked-tool.ts \
    set -e; \
    bun /tmp/fetch-mise-locked-tool.ts argocd /usr/local/bin/argocd --expected-version "${ARGOCD_CLI_VERSION#v}"; \
    chmod +x /usr/local/bin/argocd; \
    argocd version --client

# --- Velero CLI (per-arch tarball, committed SHA-256 verified) ---
RUN set -e; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in \
      amd64) varch=amd64; sha256="${VELERO_CLI_SHA256_AMD64}" ;; \
      arm64) varch=arm64; sha256="${VELERO_CLI_SHA256_ARM64}" ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    dir="velero-${VELERO_CLI_VERSION}-linux-${varch}"; \
    curl -fsSL "https://github.com/vmware-tanzu/velero/releases/download/${VELERO_CLI_VERSION}/${dir}.tar.gz" \
      -o /tmp/velero.tar.gz; \
    printf '%s  %s\n' "$sha256" /tmp/velero.tar.gz | sha256sum -c -; \
    tar -xzf /tmp/velero.tar.gz -C /tmp; \
    mv "/tmp/${dir}/velero" /usr/local/bin/velero; \
    chmod +x /usr/local/bin/velero; \
    rm -rf /tmp/velero.tar.gz "/tmp/${dir}"; \
    velero version --client-only

# --- Woodpecker CLI (per-arch tarball, committed SHA-256 verified) ---
# `toolkit woodpecker` shells out to this binary, and the homelab audit's CI
# preflight runs through it.
RUN set -e; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in \
      amd64) wparch=amd64; sha256="${WOODPECKER_CLI_SHA256_AMD64}" ;; \
      arm64) wparch=arm64; sha256="${WOODPECKER_CLI_SHA256_ARM64}" ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    curl -fsSL "https://github.com/woodpecker-ci/woodpecker/releases/download/v${WOODPECKER_CLI_VERSION}/woodpecker-cli_linux_${wparch}.tar.gz" \
      -o /tmp/wp.tar.gz; \
    printf '%s  %s\n' "$sha256" /tmp/wp.tar.gz | sha256sum -c -; \
    tar -xzf /tmp/wp.tar.gz -C /usr/local/bin woodpecker-cli; \
    chmod +x /usr/local/bin/woodpecker-cli; \
    rm /tmp/wp.tar.gz; \
    woodpecker-cli --version

# --- Temporal CLI (per-arch tarball, locked via mise.lock) ---
RUN --mount=type=bind,source=mise.lock,target=/tmp/tools.lock \
    --mount=type=bind,source=ci/scripts/images/tools/fetch-mise-locked-tool.ts,target=/tmp/fetch-mise-locked-tool.ts \
    set -e; \
    bun /tmp/fetch-mise-locked-tool.ts aqua:temporalio/cli /tmp/temporal.tar.gz --expected-version "${TEMPORAL_CLI_VERSION}"; \
    tar -xzf /tmp/temporal.tar.gz -C /usr/local/bin temporal; \
    chmod +x /usr/local/bin/temporal; \
    rm /tmp/temporal.tar.gz; \
    temporal --version

# --- Grafana CLI (per-arch tarball, committed SHA-256 verified) ---
# Supplies the native backend for toolkit's Grafana, Prometheus, Loki, and Tempo
# passthroughs.
RUN set -e; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in \
      amd64) gcxarch=amd64; sha256="${GCX_SHA256_AMD64}" ;; \
      arm64) gcxarch=arm64; sha256="${GCX_SHA256_ARM64}" ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \
    esac; \
    curl -fsSL "https://github.com/grafana/gcx/releases/download/v${GCX_VERSION}/gcx_${GCX_VERSION}_linux_${gcxarch}.tar.gz" \
      -o /tmp/gcx.tar.gz; \
    printf '%s  %s\n' "$sha256" /tmp/gcx.tar.gz | sha256sum -c -; \
    tar -xzf /tmp/gcx.tar.gz -C /usr/local/bin gcx; \
    chmod +x /usr/local/bin/gcx; \
    rm /tmp/gcx.tar.gz; \
    gcx --version

# --- Python + venv (for media subtitles and Kometa; uv is copied from ghcr.io/astral-sh/uv) ---
# apt-snapshot.sh pins every package to one dated archive.
# hadolint ignore=DL3008
RUN set -e; \
    apt-get update -qq; \
    apt-get install -y -qq --no-install-recommends python3 python3-venv; \
    rm -rf /var/lib/apt/lists/* /var/log/apt/* /var/log/dpkg.log /var/log/alternatives.log /var/cache/ldconfig/aux-cache

# Subtitle timing and independent, non-neural speech coverage run in an isolated
# environment. Every transitive package is version- and hash-locked.
COPY packages/media/scripts/subtitle-requirements.txt /opt/media-subtitles/requirements.txt
COPY packages/media/scripts/subtitle-build-requirements.txt /opt/media-subtitles/build-requirements.txt
COPY packages/media/scripts/subtitle-analysis.py /opt/media-subtitles/analysis.py
RUN python3 -m venv /opt/media-subtitles/venv && \
    uv pip install --python /opt/media-subtitles/venv/bin/python --require-hashes --only-binary :all: -r /opt/media-subtitles/build-requirements.txt && \
    uv pip install --python /opt/media-subtitles/venv/bin/python --require-hashes --no-build-isolation -r /opt/media-subtitles/requirements.txt && \
    /opt/media-subtitles/venv/bin/python -c 'from importlib.metadata import version; assert version("ffsubsync") == "0.5.1"' && \
    ln -s /opt/media-subtitles/venv/bin/ffsubsync /usr/local/bin/ffsubsync && \
    printf '%s\n' '#!/bin/sh' 'exec /opt/media-subtitles/venv/bin/python /opt/media-subtitles/analysis.py "$@"' > /usr/local/bin/media-subtitle-analysis && \
    chmod +x /usr/local/bin/media-subtitle-analysis

# --- lychee (per-arch release tarball, locked via mise.lock) ---
# Link-rot scanner for the weekly link-rot report. The tarball nests the binary
# under `lychee-<target>/lychee`.
RUN --mount=type=bind,source=mise.lock,target=/tmp/tools.lock \
    --mount=type=bind,source=ci/scripts/images/tools/fetch-mise-locked-tool.ts,target=/tmp/fetch-mise-locked-tool.ts \
    set -e; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in amd64) lycheearch=x86_64 ;; arm64) lycheearch=aarch64 ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; esac; \
    dir="lychee-${lycheearch}-unknown-linux-gnu"; \
    bun /tmp/fetch-mise-locked-tool.ts lychee /tmp/lychee.tar.gz --expected-version "${LYCHEE_VERSION#lychee-v}"; \
    tar -xzf /tmp/lychee.tar.gz -C /usr/local/bin --strip-components=1 "${dir}/lychee"; \
    chmod +x /usr/local/bin/lychee; \
    rm /tmp/lychee.tar.gz; \
    lychee --version

# --- Kometa (pinned source release, hash-locked requirements via uv) ---
# Kometa's supported local installation is the repository's requirements.txt
# plus `python kometa.py`; keeping that layout in a venv preserves the exact
# direct CLI behavior while the Temporal activity supplies config/credentials.
RUN set -e; \
    git clone --depth 1 --branch "v${KOMETA_VERSION}" "https://github.com/Kometa-Team/Kometa.git" /opt/kometa; \
    actual_commit="$(git -C /opt/kometa rev-parse HEAD)"; \
    [ "$actual_commit" = "$KOMETA_COMMIT" ] || { echo "Kometa commit mismatch (expected $KOMETA_COMMIT, got $actual_commit)" >&2; exit 1; }; \
    printf '%s  %s\n' "${KOMETA_REQUIREMENTS_SHA256}" /opt/kometa/requirements.txt | sha256sum -c -
COPY packages/temporal/kometa-requirements.txt /opt/kometa/kometa-requirements.txt
RUN set -e; \
    python3 -m venv /opt/kometa/venv; \
    uv pip install --python /opt/kometa/venv/bin/python --require-hashes -r /opt/kometa/kometa-requirements.txt; \
    printf '%s\n' '#!/bin/sh' 'exec /opt/kometa/venv/bin/python /opt/kometa/kometa.py "$@"' > /usr/local/bin/kometa; \
    chmod +x /usr/local/bin/kometa; \
    kometa --help >/dev/null

# --- PostgreSQL server binaries (per-arch tarball, locked via mise.lock) ---
# The Data Dragon updater's snapshot step runs scout-backend tests, and since
# the SQLite→Postgres migration (PR #2310) every backend test boots a local
# Postgres via ensureDevPostgres (pg_isready/psql/postgres/initdb/pg_ctl/
# createdb — packages/scout-for-lol/packages/backend/src/testing/
# postgres-server.ts). Dev/CI machines get these from mise; this image must
# carry them itself or the daily data-dragon workflow fails at its final step
# (ScoutDataDragonUpdateFailed, 2026-08-26). The full tree stays under
# /opt/postgresql because initdb resolves share/ relative to its prefix.
RUN --mount=type=bind,source=mise.lock,target=/tmp/tools.lock \
    --mount=type=bind,source=ci/scripts/images/tools/fetch-mise-locked-tool.ts,target=/tmp/fetch-mise-locked-tool.ts \
    set -e; \
    bun /tmp/fetch-mise-locked-tool.ts github:theseus-rs/postgresql-binaries /tmp/postgresql.tar.gz \
      --expected-version "${POSTGRESQL_BINARIES_VERSION}"; \
    mkdir -p /opt/postgresql; \
    tar -xzf /tmp/postgresql.tar.gz -C /opt/postgresql --strip-components=1; \
    for bin in pg_isready psql postgres initdb pg_ctl createdb dropdb; do \
      ln -s "/opt/postgresql/bin/$bin" "/usr/local/bin/$bin"; \
    done; \
    rm /tmp/postgresql.tar.gz; \
    pg_isready --version; \
    initdb --version; \
    postgres --version

# Production node_modules + closure manifests. The isolated-linker tree uses
# relative symlinks (store at node_modules/.bun), so copying the install root
# between same-rooted stages is safe. The root install inputs stay behind: they
# change with unrelated packages and nothing reads them at runtime. Kept BEFORE
# the source COPY so a source edit doesn't re-push this layer.
COPY --from=prod-deps --exclude=package.json --exclude=bun.lock --exclude=bunfig.toml --exclude=patches /app/ /app/

# Copy artifacts before the worker sources to retain their layers across
# source edits. The context excludes dist/ and generated/ from the source COPY.
COPY --from=build /app/packages/llm-models/dist packages/llm-models/dist
COPY --from=build /app/packages/glitter-context/dist packages/glitter-context/dist
COPY --from=build /app/packages/home-assistant/dist packages/home-assistant/dist
COPY --from=build /app/packages/temporal/dist/delivery-argocd.js packages/temporal/dist/delivery-argocd.js
COPY --from=media-generate /app/packages/media/generated packages/media/generated
COPY --from=toolkit-build /usr/local/bin/toolkit /usr/local/bin/toolkit
COPY --from=media-regex-build /out/media-regex /opt/media-regex
COPY --from=renovate-test-server /out/temporal-test-server /opt/renovate-test-server
COPY --from=media-generate /out/renovate-cache/prisma /opt/renovate-prisma-cache/prisma
COPY .mise.toml /app/.mise.toml
RUN --mount=type=bind,source=packages/media/scripts/regex-oracle/self-check.ts,target=/tmp/regex-self-check.ts \
    ln -s /opt/media-regex/RegexOracle /usr/local/bin/RegexOracle && bun /tmp/regex-self-check.ts

# Every guarded Argo module, so a new import of argocd.ts ships with it.
COPY --parents --exclude=**/*.test.ts packages/homelab/scripts/argocd/*.ts packages/homelab/scripts/argocd/release/*.ts ./
# Scoped source closure (toolkit ships only as the compiled binary below).
COPY --parents \
  tsconfig.base.json packages/temporal packages/media scripts/lib \
  packages/the-storm/package.json packages/the-storm/promotion/ packages/the-storm/tools/changelogs/ \
  packages/delivery/src/shared packages/delivery/src/domain/error.ts \
  packages/delivery/src/infrastructure/artifact-stores/oci-registry.ts \
  packages/homelab/scripts/helm/helm-release-core.ts packages/homelab/src/application-release-contract.ts \
  packages/homelab/src/cdk8s/scripts/delivery/worker-pool-template.ts \
  packages/homelab/src/cdk8s/scripts/onepassword/audit-consumption.ts \
  packages/homelab/src/cdk8s/src/argocd-application-readiness.ts \
  packages/homelab/src/cdk8s/src/scout-release-budgets.ts packages/homelab/src/cdk8s/src/temporal-release-budgets.ts \
  packages/homelab/src/delivery-ownership.ts packages/homelab/src/delivery-target-policy.ts \
  packages/homelab/src/static-site-delivery-ownership.ts packages/homelab/src/delivery-platform-grants.ts \
  packages/homelab/src/delivery-stage-admission.ts \
  packages/homelab/src/renovate-verification-policy.ts \
  packages/homelab/scripts/tofu/tofu-stack-manifest.ts packages/homelab/src/minecraft-delivery-receipt.schema.json \
  packages/homelab/scripts/canonical-json.ts \
  packages/the-storm/server/owned/plugins/TheStorm/plot-reconcile.json packages/the-storm/server/owned/plugins/TheStorm/fountain-reconcile.json \
  packages/the-storm/server/owned/plugins/TheStorm/rwf-archive.json \
  packages/the-storm/server/owned/plugins/TheStorm/seasonal.yml packages/the-storm/server/owned/plugins/TheStorm/updates.json \
  packages/homelab/src/apple-apps.ts packages/homelab/src/apple-apps-schemas.ts packages/homelab/src/apple-apps.json \
  packages/homelab/src/domain-registry.ts packages/homelab/src/domain-registry.json packages/homelab/src/node-addresses.ts \
  packages/temporal-observability packages/better-skill-capped-manifest \
  packages/config packages/errors-config packages/text packages/feature-flags packages/code-review \
  packages/glitter-context packages/home-assistant packages/llm-models packages/llm-observability \
  packages/agent-identity packages/s3-signed-request packages/llm-policy packages/llm-runtime \
  packages/scout-for-lol/packages/domain packages/scout-for-lol/packages/temporal \
  packages/ops-model packages/ops-clients packages/analytics/src/shared packages/incidents/src/shared \
  packages/console-server/src packages/mail/src/sender packages/mail/src/shared ./
COPY packages/homelab/scripts/git-recovery/bundle_history.py /opt/git-recovery/bundle_history.py
COPY --from=workflow-bundles /app/packages/temporal/dist/workflows-bundle.js /app/packages/temporal/dist/delivery-workflows-bundle.js packages/temporal/dist/
COPY --from=workflow-bundles /out/temporal-workflow-worker /usr/local/bin/temporal-workflow-worker
COPY --from=worker-aot /out/temporal-worker /usr/local/bin/temporal-worker

# Ensure the toolkit boots and the HA schema exists. The idempotent
# ensure-ha-schema script installs the committed stub when absent.
# Run before dropping privileges because it writes into the source tree.
RUN toolkit --version \
    && bun packages/temporal/scripts/homelab/ensure-ha-schema.ts \
    && test -s packages/temporal/dist/workflows-bundle.js \
    && test -s packages/temporal/dist/delivery-workflows-bundle.js \
    && git-lfs --version >/dev/null \
    && ffprobe -version >/dev/null \
    && ffmpeg -version >/dev/null \
    && 7zz i >/dev/null \
    && python3 -c 'import fcntl' \
    && python3 /opt/git-recovery/bundle_history.py --help >/dev/null \
    && test -f packages/media/src/filesystem/lock-helper.py
ARG VERSION=dev
ARG GIT_SHA=unknown
ENV VERSION=${VERSION}
ENV GIT_SHA=${GIT_SHA}
ENV NODE_ENV=production
LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"
LABEL red.sjer.delivery.control-plane="delivery-control-plane/v2"
LABEL red.sjer.delivery.feature-flags-modes="flags,static,disabled" red.sjer.delivery.media-schema-generations="2"

ENV BUN_INSTALL_CACHE_DIR=/tmp/bun-install-cache TEMPORAL_WORKFLOW_BUNDLE_DIR=/app/packages/temporal/dist
WORKDIR /app/packages/temporal
# Keep bun's 0700 /home/bun (not HOME=/tmp): K8s emptyDir /tmp lacks +t and breaks @swc/core (ERR_SWC_NATIVE_CACHE).
USER 1000:1000
# Reap orphaned provider/tool descendants before the dedicated UID is reused. Unreadable, and started by a second exec, tini keeps its environment private too (src/lib/worker-environment/guard.ts).
ENTRYPOINT ["/usr/bin/env", "/usr/bin/tini", "-s", "--", "/app/packages/temporal/scripts/docker-entrypoint.sh"]
CMD ["bun", "src/worker.ts"]

FROM runtime AS smoke
# Prove the bot-clone test database works with the repository's selected
# PostgreSQL major, not only that the worker and binary can print a version.
# Keep this throwaway database and tool manifest out of the production stage.
COPY .mise.toml /tmp/temporal-smoke.mise.toml
# The smoke harness ships in CI context only — the scoped source COPY
# excludes ci/, so stage it here (never in the pushed image stage).
COPY ci/scripts/images/smoke-app-in-image.ts /app/ci/scripts/images/smoke-app-in-image.ts
ARG SMOKE_TARGET=temporal-worker
ENV CI_IMAGE_SMOKE_TARGET=${SMOKE_TARGET}
# Smoke runs as uid 1000 with runtime's default /home/bun (never root, so uid-1000 failures like #1682 surface).
USER 1000:1000
SHELL ["/bin/bash", "-o", "pipefail", "-c"]
RUN bun -e 'const pin = Bun.TOML.parse(await Bun.file("/tmp/temporal-smoke.mise.toml").text()).tools["github:theseus-rs/postgresql-binaries"].version; const result = Bun.spawnSync(["postgres", "--version"]); if (result.exitCode !== 0 || !result.stdout.toString().startsWith("postgres (PostgreSQL) " + pin.split(".")[0] + ".")) throw new Error("Temporal PostgreSQL binaries must match the repository major");' \
    && initdb -D /tmp/temporal-pg-smoke -U smoke --auth=trust --encoding=UTF8 --no-locale --data-checksums \
    && pg_ctl -D /tmp/temporal-pg-smoke -w -t 30 -l /tmp/temporal-pg-smoke.log -o "-c listen_addresses='' -k /tmp -p 5489" start \
    && trap 'pg_ctl -D /tmp/temporal-pg-smoke -m fast -w stop' EXIT \
    && createdb -h /tmp -p 5489 -U smoke temporal_smoke \
    && [ "$(psql -h /tmp -p 5489 -U smoke -d temporal_smoke -v ON_ERROR_STOP=1 -At -c "SELECT current_setting('data_checksums')")" = "on" ] \
    && [ "$(psql -h /tmp -p 5489 -U smoke -d temporal_smoke -v ON_ERROR_STOP=1 -At -c "CREATE TABLE smoke (value integer); INSERT INTO smoke VALUES (42); SELECT value FROM smoke;" | tail -1)" = "42" ]
RUN cd /app/packages/media && bun scripts/smoke-poster.ts \
    && /usr/local/bin/temporal-workflow-worker --smoke \
    && /usr/local/bin/temporal-worker --smoke --check-codex-launcher
RUN bun /app/ci/scripts/images/smoke-app-in-image.ts

FROM runtime AS image
