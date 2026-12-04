# syntax=docker/dockerfile:1-labs@sha256:36366b12c1dffb228bb25e9feffb73707b93388f084f4927d2b7686dba29e76a
# temporal-worker image. Build context is the REPO ROOT (single Bun workspace,
# one root bun.lock, isolated linker). Built via `bun run docker:build` in this
# package (which passes `-f Dockerfile ../..`).
#
# This image bakes in the operator CLIs the worker's scheduled workflows shell
# out to: gh (pr-agent PR review/summary + PR creation),
# kubectl (bugsink-housekeeping / zfs-maintenance `kubectl exec`),
# talosctl / tofu / argocd / velero / woodpecker-cli / temporal / gcx / toolkit (homelab-audit-daily runbook + preflight —
# see src/activities/homelab/homelab-audit-preflight.ts REQUIRED_AUDIT_BINARIES),
# and the direct maintenance runtimes Kometa, uv, and Trivy.
# scripts/smoke.ts asserts every one of these boots + is on PATH.
#
# Multi-stage: deps does a full (dev-inclusive) install to feed shared-package
# and toolkit builds; prod-deps installs the production-only worker closure;
# runtime carries the CLI zoo plus COPY-only app layers — it never runs
# `bun install`. Dev dependencies and the rest of the monorepo source never
# reach the final image, and the source layer only invalidates when a closure
# package changes — not on every repo commit.
#
# Arch: the production cluster is amd64; local builds are arm64. Every download
# is arch-guarded (`dpkg --print-architecture`) so both build with native
# binaries — no QEMU fallback needed.
FROM public.ecr.aws/aws-cli/aws-cli:2.43.6@sha256:79f6b42c51f4a3666db5f387a68c997e68910d2f1224183381cf6f39e947bbb9 AS aws-cli
FROM node:24.24.0-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS renovate-node
FROM oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18 AS base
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
  packages/homelab/src/cdk8s/package.json \
  packages/homelab/src/helm-types/package.json \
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
COPY --from=manifests /closure/ ./
RUN XDG_CACHE_HOME=/out/renovate-cache bun install --frozen-lockfile \
  --filter '@shepherdjerred/temporal' \
  --filter '@homelab/cdk8s' \
  --filter '@shepherdjerred/toolkit'

# Seed the locked Temporal SDK's time-skipping server for offline verification.
FROM deps AS renovate-test-server
COPY --from=renovate-node /usr/local/bin/node /usr/local/bin/node
WORKDIR /app/packages/temporal
RUN mkdir -p /out/temporal-test-server \
    && TMPDIR=/out/temporal-test-server node --input-type=module -e 'import { TestWorkflowEnvironment } from "@temporalio/testing"; const environment = await TestWorkflowEnvironment.createTimeSkipping(); await environment.teardown();' \
    && test -x "$(find /out/temporal-test-server -type f -name 'temporal-test-server-sdk-typescript-*')"

# ── build: gitignored artifacts (shared dist + compiled toolkit) ────────────
# Toolkit needs the shared daemon helpers, MC protocol exports, and their
# shared lighting schema and Tracker contract at compile time. Workspace
# manifests are in deps.
FROM deps AS build
COPY --parents \
  tsconfig.base.json \
  packages/scout-for-lol/tsconfig.base.json \
  packages/temporal \
  packages/the-storm/package.json \
  packages/the-storm/promotion/ \
  packages/delivery/src/shared \
  packages/homelab \
  scripts/lib \
  packages/media \
  packages/the-storm/server/owned/plugins/TheStorm/plot-reconcile.json \
  packages/the-storm/server/owned/plugins/TheStorm/fountain-reconcile.json \
  packages/the-storm/server/owned/plugins/TheStorm/rwf-archive.json \
  packages/the-storm/server/owned/plugins/TheStorm/seasonal.yml \
  packages/homelab/src/domain-registry.ts \
  packages/homelab/src/domain-registry.json \
  packages/homelab/src/node-addresses.ts \
  packages/feature-flags \
  packages/code-review \
  packages/glitter-context \
  packages/home-assistant \
  packages/llm-models \
  packages/scout-for-lol/packages/domain \
  packages/scout-for-lol/packages/data \
  packages/toolkit \
  packages/agent-identity \
  packages/analytics/src/shared \
  packages/artifacts/src/shared \
  packages/errors/src/shared \
  packages/console-server/src \
  packages/experiments/src/contract.ts \
  packages/incidents/src/shared \
  packages/security/src/shared \
  packages/tracker/src/shared \
  packages/unix-socket-daemon/src \
  packages/mc-harness/src/protocol \
  packages/mc-build/src/registry/lighting.ts \
  packages/config \
  packages/bugsink-config \
  packages/text \
  packages/ops-model \
  packages/ops-clients \
  packages/version-catalog/package.json \
  packages/version-catalog/src \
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
# Media activities use the generated Prisma client, including on Node workers.
# Retain Prisma's versioned engine and checksum for the sealed verifier.
RUN cd packages/media \
    && XDG_CACHE_HOME=/out/renovate-cache bun run generate \
    && test -n "$(find /out/renovate-cache/prisma -type f -name schema-engine.sha256 -print -quit)"
# Compile the in-tree toolkit CLI into a single static binary. The
# homelab-audit runbook + preflight shell out through toolkit workflows and
# native CLI passthroughs (`alerts`, `bugsink`, `prom`, `loki`, `grafana`);
# it's compiled here (not `bun add -g`) because it lives in the workspace
# source. `--external ffmpeg-static` matches the package's own build script (a
# native shim that must not be bundled).
RUN cd packages/toolkit && bun build ./src/index.ts --compile --external ffmpeg-static --outfile=/usr/local/bin/toolkit \
    && chmod +x /usr/local/bin/toolkit \
    && toolkit --version

# ── prod-deps: production-only node_modules, cached on manifests ────────────
FROM base AS prod-deps
COPY --parents bunfig.toml ./
COPY --from=manifests /closure/ ./
RUN bun install --frozen-lockfile --production --filter '@shepherdjerred/temporal'
# Bun can skip the .bin links between dependency-cycle members on a cold
# install; complete them so the production tree reproduces.
COPY ci/scripts/images/complete-bin-links.ts /tools/
RUN bun /tools/complete-bin-links.ts node_modules/.bun
COPY ci/scripts/images/harden-codex-launcher.ts /tools/
RUN bun /tools/harden-codex-launcher.ts /app/packages/temporal /app/node_modules/.bun

# Publish the source-compatible regex engine with its runtime. The SDK stays
# in this build stage; workers execute the bounded protocol without compiling.
FROM base AS media-regex-build
SHELL ["/bin/bash", "-o", "pipefail", "-c"]
# Match the repository SDK pin; checksum pins match the upstream SDK artifacts.
# renovate: datasource=dotnet-version depName=dotnet-sdk
ARG DOTNET_SDK_VERSION=10.0.405
ARG DOTNET_SDK_SHA512_AMD64=04194d97c08e371b9a91fa0617ad23dc6b228d3f7c776201c01af1433d569f95f3f30c88c6617c3bbc70f54eb8b4c4333a8b02bdb3ec80fb684dce54e2a37da5
ARG DOTNET_SDK_SHA512_ARM64=edd11c67120c01ca567547f5eaf018fbff6dad7f3bf09b2528b81f4e52c99aec931be3a486552578b988937ef3fabf7a097e9d9fdc91473c79503ae3cee8d7bb
ENV DOTNET_ROOT=/opt/dotnet \
    DOTNET_CLI_TELEMETRY_OPTOUT=1 \
    DOTNET_NOLOGO=1 \
    PATH="/opt/dotnet:${PATH}"
COPY .mise.toml /tmp/media-mise.toml
# Debian's archive removes superseded point releases; the base digest owns
# reproducibility while system security fixes remain available.
# hadolint ignore=DL3008
RUN apt-get update -qq \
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
    packages/media/src/migration/regex-protocol.schema.json \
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
RUN ln -s /usr/local/aws-cli/v2/current/bin/aws /usr/local/bin/aws && aws --version

# Fail-fast shell for every RUN in this stage: the CLI installs pipe curl into
# tar and cat into sha256sum, and a failed producer must fail the build rather
# than be masked by the consumer.
SHELL ["/bin/bash", "-o", "pipefail", "-c"]

# Pinned operator CLI versions.
# renovate: datasource=github-releases depName=cli/cli
ARG GH_CLI_VERSION=2.106.1
# renovate: datasource=github-releases depName=kubernetes/kubernetes
ARG KUBECTL_VERSION=v1.37.3
# renovate: datasource=github-releases depName=siderolabs/talos
ARG TALOSCTL_VERSION=v1.14.8
# renovate: datasource=github-releases depName=opentofu/opentofu
ARG TOFU_VERSION=1.13.11
# renovate: datasource=github-releases depName=argoproj/argo-cd
ARG ARGOCD_CLI_VERSION=v3.6.3
# renovate: datasource=github-releases depName=vmware-tanzu/velero
ARG VELERO_CLI_VERSION=v1.18.4
# renovate: datasource=github-releases depName=woodpecker-ci/woodpecker
ARG WOODPECKER_CLI_VERSION=3.21.0
# renovate: datasource=github-tags depName=temporalio/cli
ARG TEMPORAL_CLI_VERSION=1.10.2
# renovate: datasource=github-releases depName=grafana/gcx
ARG GCX_VERSION=1.10.0
# renovate: datasource=pypi depName=uv
ARG UV_VERSION=0.13.13
# renovate: datasource=github-releases depName=aquasecurity/trivy
ARG TRIVY_VERSION=0.76.2
# lychee tags carry a `lychee-v` prefix, so the pinned value is the full tag.
# renovate: datasource=github-releases depName=lycheeverse/lychee versioning=regex:^lychee-v(?<major>\d+)\.(?<minor>\d+)\.(?<patch>\d+)$
ARG LYCHEE_VERSION=lychee-v0.24.2
# Kometa is cloned at this tag and the build fails unless the clone's HEAD is
# KOMETA_COMMIT, so the tag and its commit move together.
# renovate: datasource=github-tags depName=Kometa-Team/Kometa extractVersion=^v(?<version>\d+\.\d+\.\d+)$
ARG KOMETA_VERSION=2.5.5
ARG KOMETA_COMMIT=1ec206b4c9dd0e9f9ea7b9e7a4e2e56b349e68d0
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
# Unpinned on purpose: Debian/Ubuntu drop superseded point releases from the
# archive, so an exact `pkg=version` pin turns every upstream security respin
# into a build failure here. Reproducibility would need a snapshot archive, not
# a version pin. Acknowledged per-site so a NEW unpinned install still fails.
# hadolint ignore=DL3008
RUN set -e; \
    apt-get update -qq; \
    apt-get install -y -qq --no-install-recommends bubblewrap ca-certificates curl ffmpeg fonts-dejavu-core git git-lfs iptables libatomic1 libgssapi-krb5-2 libicu76 libssl3t64 libstdc++6 libxml2 procps socat tini tzdata util-linux xz-utils; \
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

# --- gh CLI (per-arch release tarball) ---
RUN set -e; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in amd64) gharch=amd64 ;; arm64) gharch=arm64 ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; esac; \
    curl -fsSL "https://github.com/cli/cli/releases/download/v${GH_CLI_VERSION}/gh_${GH_CLI_VERSION}_linux_${gharch}.tar.gz" \
      | tar xz -C /usr/local/bin --strip-components=2 "gh_${GH_CLI_VERSION}_linux_${gharch}/bin/gh"; \
    gh --version

# --- kubectl (per-arch, SHA256-verified against dl.k8s.io) ---
RUN set -e; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in amd64) k8sarch=amd64 ;; arm64) k8sarch=arm64 ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; esac; \
    base="https://dl.k8s.io/release/${KUBECTL_VERSION}/bin/linux/${k8sarch}/kubectl"; \
    curl -fsSL "$base" -o /usr/local/bin/kubectl; \
    curl -fsSL "$base.sha256" -o /tmp/kubectl.sha256; \
    echo "$(cat /tmp/kubectl.sha256)  /usr/local/bin/kubectl" | sha256sum -c -; \
    chmod +x /usr/local/bin/kubectl; \
    rm /tmp/kubectl.sha256; \
    kubectl version --client

# --- talosctl (per-arch binary; no stable checksums file — verify by exec) ---
RUN set -e; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in amd64) tarch=amd64 ;; arm64) tarch=arm64 ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; esac; \
    curl -fsSL "https://github.com/siderolabs/talos/releases/download/${TALOSCTL_VERSION}/talosctl-linux-${tarch}" \
      -o /usr/local/bin/talosctl; \
    chmod +x /usr/local/bin/talosctl; \
    talosctl version --client

# --- OpenTofu (per-arch tarball, SHA256-verified) ---
RUN set -e; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in amd64) tofuarch=amd64 ;; arm64) tofuarch=arm64 ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; esac; \
    base="https://github.com/opentofu/opentofu/releases/download/v${TOFU_VERSION}"; \
    tarball="tofu_${TOFU_VERSION}_linux_${tofuarch}.tar.gz"; \
    curl -fsSL "$base/$tarball" -o /tmp/tofu.tar.gz; \
    curl -fsSL "$base/tofu_${TOFU_VERSION}_SHA256SUMS" -o /tmp/tofu.checksums.txt; \
    expected="$(grep " $tarball$" /tmp/tofu.checksums.txt | awk '{print $1}')"; \
    [ -n "$expected" ] || { echo "no checksum entry for $tarball" >&2; exit 1; }; \
    actual="$(sha256sum /tmp/tofu.tar.gz | awk '{print $1}')"; \
    [ "$expected" = "$actual" ] || { echo "tofu checksum mismatch (expected $expected, got $actual)" >&2; exit 1; }; \
    tar -xzf /tmp/tofu.tar.gz -C /usr/local/bin tofu; \
    chmod +x /usr/local/bin/tofu; \
    rm /tmp/tofu.tar.gz /tmp/tofu.checksums.txt; \
    tofu version

# --- ArgoCD CLI (per-arch binary; no stable checksums file — verify by exec) ---
RUN set -e; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in amd64) acarch=amd64 ;; arm64) acarch=arm64 ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; esac; \
    curl -fsSL "https://github.com/argoproj/argo-cd/releases/download/${ARGOCD_CLI_VERSION}/argocd-linux-${acarch}" \
      -o /usr/local/bin/argocd; \
    chmod +x /usr/local/bin/argocd; \
    argocd version --client

# --- Velero CLI (per-arch tarball) ---
RUN set -e; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in amd64) varch=amd64 ;; arm64) varch=arm64 ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; esac; \
    dir="velero-${VELERO_CLI_VERSION}-linux-${varch}"; \
    curl -fsSL "https://github.com/vmware-tanzu/velero/releases/download/${VELERO_CLI_VERSION}/${dir}.tar.gz" \
      -o /tmp/velero.tar.gz; \
    tar -xzf /tmp/velero.tar.gz -C /tmp; \
    mv "/tmp/${dir}/velero" /usr/local/bin/velero; \
    chmod +x /usr/local/bin/velero; \
    rm -rf /tmp/velero.tar.gz "/tmp/${dir}"; \
    velero version --client-only

# --- Woodpecker CLI (per-arch tarball, SHA256-verified) ---
# `toolkit woodpecker` shells out to this binary, and the homelab audit's CI
# preflight runs through it.
RUN set -e; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in amd64) wparch=amd64 ;; arm64) wparch=arm64 ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; esac; \
    base="https://github.com/woodpecker-ci/woodpecker/releases/download/v${WOODPECKER_CLI_VERSION}"; \
    tarball="woodpecker-cli_linux_${wparch}.tar.gz"; \
    curl -fsSL "$base/$tarball" -o /tmp/wp.tar.gz; \
    curl -fsSL "$base/checksums.txt" -o /tmp/wp.checksums.txt; \
    expected="$(grep " $tarball$" /tmp/wp.checksums.txt | awk '{print $1}')"; \
    [ -n "$expected" ] || { echo "no checksum entry for $tarball" >&2; exit 1; }; \
    actual="$(sha256sum /tmp/wp.tar.gz | awk '{print $1}')"; \
    [ "$expected" = "$actual" ] || { echo "woodpecker-cli checksum mismatch (expected $expected, got $actual)" >&2; exit 1; }; \
    tar -xzf /tmp/wp.tar.gz -C /usr/local/bin woodpecker-cli; \
    chmod +x /usr/local/bin/woodpecker-cli; \
    rm /tmp/wp.tar.gz /tmp/wp.checksums.txt; \
    woodpecker-cli --version

# --- Temporal CLI (per-arch tarball, SHA256-verified) ---
RUN set -e; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in amd64) tcarch=amd64 ;; arm64) tcarch=arm64 ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; esac; \
    base="https://github.com/temporalio/cli/releases/download/v${TEMPORAL_CLI_VERSION}"; \
    tarball="temporal_cli_${TEMPORAL_CLI_VERSION}_linux_${tcarch}.tar.gz"; \
    curl -fsSL "$base/$tarball" -o /tmp/temporal.tar.gz; \
    curl -fsSL "$base/checksums.txt" -o /tmp/temporal.checksums.txt; \
    expected="$(grep " $tarball$" /tmp/temporal.checksums.txt | awk '{print $1}')"; \
    [ -n "$expected" ] || { echo "no checksum entry for $tarball" >&2; exit 1; }; \
    actual="$(sha256sum /tmp/temporal.tar.gz | awk '{print $1}')"; \
    [ "$expected" = "$actual" ] || { echo "temporal checksum mismatch (expected $expected, got $actual)" >&2; exit 1; }; \
    tar -xzf /tmp/temporal.tar.gz -C /usr/local/bin temporal; \
    chmod +x /usr/local/bin/temporal; \
    rm /tmp/temporal.tar.gz /tmp/temporal.checksums.txt; \
    temporal --version

# --- Grafana CLI (per-arch tarball, SHA256-verified) ---
# Supplies the native backend for toolkit's Grafana, Prometheus, Loki, and Tempo
# passthroughs. The release layout matches temporalio/cli above: a bare
# `gcx` binary at the tarball root plus a `<name>_<version>_checksums.txt`.
RUN set -e; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in amd64) gcxarch=amd64 ;; arm64) gcxarch=arm64 ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; esac; \
    base="https://github.com/grafana/gcx/releases/download/v${GCX_VERSION}"; \
    tarball="gcx_${GCX_VERSION}_linux_${gcxarch}.tar.gz"; \
    curl -fsSL "$base/$tarball" -o /tmp/gcx.tar.gz; \
    curl -fsSL "$base/gcx_${GCX_VERSION}_checksums.txt" -o /tmp/gcx.checksums.txt; \
    expected="$(grep " $tarball$" /tmp/gcx.checksums.txt | awk '{print $1}')"; \
    [ -n "$expected" ] || { echo "no checksum entry for $tarball" >&2; exit 1; }; \
    actual="$(sha256sum /tmp/gcx.tar.gz | awk '{print $1}')"; \
    [ "$expected" = "$actual" ] || { echo "gcx checksum mismatch (expected $expected, got $actual)" >&2; exit 1; }; \
    tar -xzf /tmp/gcx.tar.gz -C /usr/local/bin gcx; \
    chmod +x /usr/local/bin/gcx; \
    rm /tmp/gcx.tar.gz /tmp/gcx.checksums.txt; \
    gcx --version

# --- Python + pip (required by the uv install below) ---
# Unpinned on purpose: Debian/Ubuntu drop superseded point releases from the
# archive, so an exact `pkg=version` pin turns every upstream security respin
# into a build failure here. Reproducibility would need a snapshot archive, not
# a version pin. Acknowledged per-site so a NEW unpinned install still fails.
# hadolint ignore=DL3008
RUN set -e; \
    apt-get update -qq; \
    apt-get install -y -qq --no-install-recommends python3 python3-pip python3-venv; \
    rm -rf /var/lib/apt/lists/* /var/log/apt/* /var/log/dpkg.log /var/log/alternatives.log /var/cache/ldconfig/aux-cache

# --- uv (pinned PyPI release) ---
RUN pip3 install --no-cache-dir --break-system-packages "uv==${UV_VERSION}" && uv --version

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

# --- Trivy (per-arch release tarball, SHA256-verified) ---
RUN set -e; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in amd64) trivyarch=64bit ;; arm64) trivyarch=ARM64 ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; esac; \
    base="https://github.com/aquasecurity/trivy/releases/download/v${TRIVY_VERSION}"; \
    tarball="trivy_${TRIVY_VERSION}_Linux-${trivyarch}.tar.gz"; \
    curl -fsSL "$base/$tarball" -o /tmp/trivy.tar.gz; \
    curl -fsSL "$base/trivy_${TRIVY_VERSION}_checksums.txt" -o /tmp/trivy.checksums.txt; \
    expected="$(grep " $tarball$" /tmp/trivy.checksums.txt | awk '{print $1}')"; \
    [ -n "$expected" ] || { echo "no checksum entry for $tarball" >&2; exit 1; }; \
    actual="$(sha256sum /tmp/trivy.tar.gz | awk '{print $1}')"; \
    [ "$expected" = "$actual" ] || { echo "trivy checksum mismatch (expected $expected, got $actual)" >&2; exit 1; }; \
    tar -xzf /tmp/trivy.tar.gz -C /usr/local/bin trivy; \
    chmod +x /usr/local/bin/trivy; \
    rm /tmp/trivy.tar.gz /tmp/trivy.checksums.txt; \
    trivy version

# --- lychee (per-arch release tarball, SHA256-verified) ---
# Link-rot scanner for the weekly link-rot report. Each release asset ships a
# sibling `.sha256` file; the tarball nests the binary under
# `lychee-<target>/lychee`.
RUN set -e; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in amd64) lycheearch=x86_64 ;; arm64) lycheearch=aarch64 ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; esac; \
    base="https://github.com/lycheeverse/lychee/releases/download/${LYCHEE_VERSION}"; \
    dir="lychee-${lycheearch}-unknown-linux-gnu"; \
    tarball="${dir}.tar.gz"; \
    curl -fsSL "$base/$tarball" -o /tmp/lychee.tar.gz; \
    curl -fsSL "$base/$tarball.sha256" -o /tmp/lychee.sha256; \
    expected="$(awk '{print $1}' /tmp/lychee.sha256)"; \
    [ -n "$expected" ] || { echo "no checksum for $tarball" >&2; exit 1; }; \
    actual="$(sha256sum /tmp/lychee.tar.gz | awk '{print $1}')"; \
    [ "$expected" = "$actual" ] || { echo "lychee checksum mismatch (expected $expected, got $actual)" >&2; exit 1; }; \
    tar -xzf /tmp/lychee.tar.gz -C /usr/local/bin --strip-components=1 "${dir}/lychee"; \
    chmod +x /usr/local/bin/lychee; \
    rm /tmp/lychee.tar.gz /tmp/lychee.sha256; \
    lychee --version

# --- Kometa (pinned source release, direct command-line install) ---
# Kometa's supported local installation is the repository's requirements.txt
# plus `python kometa.py`; keeping that layout in a venv preserves the exact
# direct CLI behavior while the Temporal activity supplies config/credentials.
RUN set -e; \
    git clone --depth 1 --branch "v${KOMETA_VERSION}" "https://github.com/Kometa-Team/Kometa.git" /opt/kometa; \
    actual_commit="$(git -C /opt/kometa rev-parse HEAD)"; \
    [ "$actual_commit" = "$KOMETA_COMMIT" ] || { echo "Kometa commit mismatch (expected $KOMETA_COMMIT, got $actual_commit)" >&2; exit 1; }; \
    python3 -m venv /opt/kometa/venv; \
    /opt/kometa/venv/bin/python -m pip install --no-cache-dir --upgrade pip; \
    /opt/kometa/venv/bin/pip install --no-cache-dir -r /opt/kometa/requirements.txt; \
    printf '%s\n' '#!/bin/sh' 'exec /opt/kometa/venv/bin/python /opt/kometa/kometa.py "$@"' > /usr/local/bin/kometa; \
    chmod +x /usr/local/bin/kometa; \
    kometa --help >/dev/null

# --- PostgreSQL server binaries (per-arch tarball, SHA256-verified) ---
# The Data Dragon updater's snapshot step runs scout-backend tests, and since
# the SQLite→Postgres migration (PR #2310) every backend test boots a local
# Postgres via ensureDevPostgres (pg_isready/psql/postgres/initdb/pg_ctl/
# createdb — packages/scout-for-lol/packages/backend/src/testing/
# postgres-server.ts). Dev/CI machines get these from mise; this image must
# carry them itself or the daily data-dragon workflow fails at its final step
# (ScoutDataDragonUpdateFailed, 2026-08-26). The full tree stays under
# /opt/postgresql because initdb resolves share/ relative to its prefix.
RUN set -e; \
    arch="$(dpkg --print-architecture)"; \
    case "$arch" in amd64) pgarch=x86_64 ;; arm64) pgarch=aarch64 ;; \
      *) echo "unsupported architecture: $arch" >&2; exit 1 ;; esac; \
    base="https://github.com/theseus-rs/postgresql-binaries/releases/download/${POSTGRESQL_BINARIES_VERSION}"; \
    tarball="postgresql-${POSTGRESQL_BINARIES_VERSION}-${pgarch}-unknown-linux-gnu.tar.gz"; \
    curl -fsSL "$base/$tarball" -o /tmp/postgresql.tar.gz; \
    curl -fsSL "$base/$tarball.sha256" -o /tmp/postgresql.sha256; \
    expected="$(awk '{print $1}' /tmp/postgresql.sha256)"; \
    [ -n "$expected" ] || { echo "no checksum for $tarball" >&2; exit 1; }; \
    actual="$(sha256sum /tmp/postgresql.tar.gz | awk '{print $1}')"; \
    [ "$expected" = "$actual" ] || { echo "postgresql-binaries checksum mismatch (expected $expected, got $actual)" >&2; exit 1; }; \
    mkdir -p /opt/postgresql; \
    tar -xzf /tmp/postgresql.tar.gz -C /opt/postgresql --strip-components=1; \
    for bin in pg_isready psql postgres initdb pg_ctl createdb dropdb; do \
      ln -s "/opt/postgresql/bin/$bin" "/usr/local/bin/$bin"; \
    done; \
    rm /tmp/postgresql.tar.gz /tmp/postgresql.sha256; \
    pg_isready --version; \
    initdb --version; \
    postgres --version

# Production node_modules + closure manifests. The isolated-linker tree uses
# relative symlinks (store at node_modules/.bun), so copying the install root
# between same-rooted stages is safe. The root install inputs stay behind: they
# change with unrelated packages and nothing reads them at runtime. Kept BEFORE
# the source COPY so a source edit doesn't re-push this layer.
COPY --from=prod-deps --exclude=package.json --exclude=bun.lock --exclude=bunfig.toml --exclude=patches /app/ /app/

# Scoped source closure (toolkit ships only as the compiled binary below).
COPY --parents \
  tsconfig.base.json \
  packages/temporal \
  packages/the-storm/package.json \
  packages/the-storm/promotion/ \
  packages/delivery/src/shared \
  packages/delivery/src/domain/error.ts \
  packages/delivery/src/infrastructure/artifact-stores/oci-registry.ts \
  scripts/lib \
  packages/homelab/scripts/argocd/argocd-delivery.ts \
  packages/homelab/scripts/argocd/argocd-apply-safety.ts \
  packages/homelab/scripts/argocd/argocd-comparison.ts \
  packages/homelab/scripts/argocd/argocd-field-managers.ts \
  packages/homelab/scripts/argocd/argocd-rendered-targets.ts \
  packages/homelab/scripts/argocd/argocd-destructive-changes.ts \
  packages/homelab/scripts/argocd/argocd-hooks.ts \
  packages/homelab/scripts/argocd/argocd-json-path.ts \
  packages/homelab/scripts/argocd/argocd-auto-sync-policy.ts \
  packages/homelab/scripts/argocd/argocd-child-sync-timeout.ts \
  packages/homelab/scripts/argocd/argocd-delivery-recovery.ts \
  packages/homelab/scripts/argocd/argocd-ignored-differences.ts \
  packages/homelab/scripts/argocd/argocd-media-ingress-prunes.ts \
  packages/homelab/scripts/argocd/argocd-manifest-overrides.ts \
  packages/homelab/scripts/argocd/argocd-release-result.ts \
  packages/homelab/scripts/argocd/argocd-release-scheduling.ts \
  packages/homelab/scripts/argocd/argocd-verified-receipt.ts \
  packages/homelab/scripts/argocd/argocd.ts \
  packages/homelab/scripts/helm/helm-release-core.ts \
  packages/homelab/src/application-release-contract.ts \
  packages/homelab/src/cdk8s/scripts/delivery/image-refresh-template.ts \
  packages/homelab/src/cdk8s/scripts/delivery/worker-pool-template.ts \
  packages/homelab/src/cdk8s/scripts/onepassword/audit-consumption.ts \
  packages/homelab/src/cdk8s/src/argocd-application-readiness.ts \
  packages/homelab/src/cdk8s/src/scout-release-budgets.ts \
  packages/homelab/src/cdk8s/src/temporal-release-budgets.ts \
  packages/homelab/src/delivery-ownership.ts \
  packages/homelab/src/delivery-target-policy.ts \
  packages/homelab/src/static-site-delivery-ownership.ts \
  packages/homelab/src/delivery-platform-grants.ts \
  packages/homelab/src/delivery-stage-admission.ts \
  packages/homelab/src/renovate-verification-policy.ts \
  packages/homelab/scripts/tofu/tofu-stack-manifest.ts \
  packages/homelab/src/minecraft-delivery-receipt.schema.json \
  packages/homelab/scripts/canonical-json.ts \
  packages/media \
  packages/the-storm/server/owned/plugins/TheStorm/plot-reconcile.json \
  packages/the-storm/server/owned/plugins/TheStorm/fountain-reconcile.json \
  packages/the-storm/server/owned/plugins/TheStorm/rwf-archive.json \
  packages/the-storm/server/owned/plugins/TheStorm/seasonal.yml \
  packages/homelab/src/domain-registry.ts \
  packages/homelab/src/domain-registry.json \
  packages/homelab/src/node-addresses.ts \
  packages/temporal-observability \
  packages/config \
  packages/bugsink-config \
  packages/text \
  packages/feature-flags \
  packages/code-review \
  packages/glitter-context \
  packages/home-assistant \
  packages/llm-models \
  packages/llm-observability \
  packages/agent-identity \
  packages/s3-signed-request \
  packages/llm-runtime \
  packages/scout-for-lol/packages/domain \
  packages/scout-for-lol/packages/temporal \
  packages/ops-model \
  packages/ops-clients \
  packages/analytics/src/shared \
  packages/incidents/src/shared \
  packages/console-server/src \
  packages/mail/src/sender \
  packages/mail/src/shared \
  ./

# Built artifacts from the build stage.
COPY --from=build /app/packages/llm-models/dist packages/llm-models/dist
COPY --from=build /app/packages/glitter-context/dist packages/glitter-context/dist
COPY --from=build /app/packages/home-assistant/dist packages/home-assistant/dist
COPY --from=build /app/packages/temporal/dist/delivery-argocd.js packages/temporal/dist/delivery-argocd.js
COPY --from=build /app/packages/media/generated packages/media/generated
COPY --from=build /usr/local/bin/toolkit /usr/local/bin/toolkit
COPY --from=media-regex-build /out/media-regex /opt/media-regex
COPY --from=renovate-test-server /out/temporal-test-server /opt/renovate-test-server
COPY --from=build /out/renovate-cache/prisma /opt/renovate-prisma-cache/prisma
COPY .mise.toml /app/.mise.toml
RUN ln -s /opt/media-regex/RegexOracle /usr/local/bin/RegexOracle

# Verify the copied toolkit binary boots, then ensure the HA schema: the worker
# imports `#generated/ha-schema.ts` (type-only, but keep the file present so
# any runtime `import` resolves). ensure-ha-schema copies the committed stub
# into place if a generated schema isn't present. Idempotent, dependency-free —
# runs here because it writes into the source tree.
RUN toolkit --version \
    && bun packages/temporal/scripts/homelab/ensure-ha-schema.ts \
    && git-lfs --version >/dev/null \
    && ffprobe -version >/dev/null \
    && ffmpeg -version >/dev/null \
    && 7zz i >/dev/null \
    && python3 -c 'import fcntl' \
    && test -f packages/media/src/filesystem/lock-helper.py
RUN bun -e 'const request = {protocolVersion: 1, requests: [{pattern: "(?<=Movie[ .])2160p", value: "Movie.2160P.WEB"}, {pattern: "(?<!HD)TV", value: "HDTV"}, {pattern: "(", value: "invalid"}]}; const result = Bun.spawnSync(["RegexOracle"], {stdin: Buffer.from(JSON.stringify(request)), stdout: "pipe", stderr: "pipe"}); if (result.exitCode !== 0) throw new Error("Media regex runtime failed"); const output = JSON.parse(result.stdout.toString()); if (output.protocolVersion !== 1 || output.engine !== "dotnet-ignorecase" || output.culture !== "en-US" || JSON.stringify(output.observations.map(item => item.result)) !== JSON.stringify(["match", "no_match", "unknown"])) throw new Error("Media regex protocol mismatch");'

ARG VERSION=dev
ARG GIT_SHA=unknown
ENV VERSION=${VERSION}
ENV GIT_SHA=${GIT_SHA}
ENV NODE_ENV=production
LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"
LABEL red.sjer.delivery.control-plane="delivery-control-plane/v2"
LABEL red.sjer.delivery.feature-flags-modes="flags,static,disabled"

# Point Bun's runtime install cache at a writable path — the runtime user may
# not be able to write the default root-owned cache location.
ENV BUN_INSTALL_CACHE_DIR=/tmp/bun-install-cache

# Run from the package dir so Bun resolves this package's tsconfig + imports map
# (the `#generated/*`, `#activities/*`, … subpath imports).
WORKDIR /app/packages/temporal
# Reap orphaned provider/tool descendants before the dedicated UID is reused.
ENTRYPOINT ["/usr/bin/tini", "-s", "--"]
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
# Smoke runs as the non-root deploy uid (1000, the app deployment convention),
# never root: a root smoke cannot see uid-1000-only failures — the Prisma
# engines EACCES crash-loop (#1682) passed root smoke and died in prod. HOME
# points at /tmp so any tool cache has a writable target.
USER 1000:1000
ENV HOME=/tmp
SHELL ["/bin/bash", "-o", "pipefail", "-c"]
RUN bun -e 'const pin = Bun.TOML.parse(await Bun.file("/tmp/temporal-smoke.mise.toml").text()).tools["github:theseus-rs/postgresql-binaries"].version; const result = Bun.spawnSync(["postgres", "--version"]); if (result.exitCode !== 0 || !result.stdout.toString().startsWith("postgres (PostgreSQL) " + pin.split(".")[0] + ".")) throw new Error("Temporal PostgreSQL binaries must match the repository major");' \
    && initdb -D /tmp/temporal-pg-smoke -U smoke --auth=trust --encoding=UTF8 --no-locale --data-checksums \
    && pg_ctl -D /tmp/temporal-pg-smoke -w -t 30 -l /tmp/temporal-pg-smoke.log -o "-c listen_addresses='' -k /tmp -p 5489" start \
    && trap 'pg_ctl -D /tmp/temporal-pg-smoke -m fast -w stop' EXIT \
    && createdb -h /tmp -p 5489 -U smoke temporal_smoke \
    && [ "$(psql -h /tmp -p 5489 -U smoke -d temporal_smoke -v ON_ERROR_STOP=1 -At -c "SELECT current_setting('data_checksums')")" = "on" ] \
    && [ "$(psql -h /tmp -p 5489 -U smoke -d temporal_smoke -v ON_ERROR_STOP=1 -At -c "CREATE TABLE smoke (value integer); INSERT INTO smoke VALUES (42); SELECT value FROM smoke;" | tail -1)" = "42" ]
RUN cd /app/packages/media && bun scripts/smoke-poster.ts
RUN bun /app/ci/scripts/images/smoke-app-in-image.ts

FROM runtime AS image
