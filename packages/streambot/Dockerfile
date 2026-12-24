# syntax=docker/dockerfile:1-labs@sha256:36366b12c1dffb228bb25e9feffb73707b93388f084f4927d2b7686dba29e76a
# streambot image. Build context is the REPO ROOT (single Bun workspace, one
# root bun.lock, isolated linker). Built via `bun run docker:build` in this
# package (which passes `-f Dockerfile ../..`).
#
# streambot shells out to ffmpeg (transcode) and a system yt-dlp
# (/usr/local/bin/yt-dlp, config default). The Intel VAAPI iHD hardware-encode
# driver (intel-media-va-driver-non-free) is x86-only and installed amd64-only;
# arm64 builds fall back to software encoding.
#
# Multi-stage: base-build carries the C/C++ toolchain the native
# trustedDependencies postinstalls (node-datachannel, node-av) need during
# `bun install`; BOTH install stages inherit it so the native builds behave
# identically. npm is also installed because prebuild-install uses it for the
# source-build fallback when a native prebuild is unavailable. The runtime
# stage keeps only the ffmpeg/VAAPI runtime stack — no compilers. Dev
# dependencies and the rest of the monorepo source never reach the final
# image, and the source layer only invalidates when a closure package changes —
# not on every repo commit.
FROM oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18 AS base
WORKDIR /app

# ── base-build: runtime libs + build toolchain for native postinstalls ──────
# Mirrors the old single-stage apt layer exactly (ffmpeg + VAAPI + compilers)
# so the node-datachannel / node-av native builds see the same environment.
FROM base AS base-build
# Unpinned on purpose: Debian/Ubuntu drop superseded point releases from the
# archive, so an exact `pkg=version` pin turns every upstream security respin
# into a build failure here. Reproducibility would need a snapshot archive, not
# a version pin. Acknowledged per-site so a NEW unpinned install still fails.
# hadolint ignore=DL3008
RUN set -e; \
    if [ -f /etc/apt/sources.list.d/debian.sources ]; then \
      sed -i 's/^Components: main.*/Components: main contrib non-free non-free-firmware/' /etc/apt/sources.list.d/debian.sources; \
    fi; \
    if [ -f /etc/apt/sources.list ]; then \
      sed -i 's/ main$/ main contrib non-free non-free-firmware/' /etc/apt/sources.list; \
    fi; \
    apt-get update -qq; \
    apt-get install -y -qq --no-install-recommends \
      ca-certificates curl npm python3 build-essential cmake pkg-config \
      ffmpeg libva2 libva-drm2 vainfo; \
    if [ "$(dpkg --print-architecture)" = "amd64" ]; then \
      apt-get install -y -qq --no-install-recommends intel-media-va-driver-non-free; \
    fi; \
    rm -rf /var/lib/apt/lists/*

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
  '@shepherdjerred/streambot'

# ── deps: full install (dev deps) — feeds the dist builds below ─────────────
FROM base-build AS deps
COPY --parents bunfig.toml packages/discord-video-stream/prebuilds-patched/ ./
COPY --from=manifests /closure/ ./
RUN bun install --frozen-lockfile --filter '@shepherdjerred/streambot'

# ── build: the two dist-resolving fork deps ─────────────────────────────────
# discord-video-stream and discord-stream-lifecycle both resolve their package
# entry to a gitignored `dist/`; streambot imports them, so compile both
# (consumers crash at startup with `Cannot find module` otherwise).
FROM deps AS build
COPY --exclude=packages/streambot/test/fixtures/voice-corpus \
  --exclude=packages/streambot/test/web \
  --exclude=packages/streambot/e2e/web-local.ts --parents \
  tsconfig.base.json \
  packages/streambot \
  packages/loaded \
  packages/discord-stream-lifecycle \
  packages/discord-video-stream \
  packages/voice-assistant \
  packages/llm-models \
  packages/analytics-client \
  packages/bugsink-config \
  ./
RUN cd packages/discord-stream-lifecycle && bun run build \
 && cd /app/packages/discord-video-stream && bun run build \
 && cd /app/packages/llm-models && bun run build \
 && cd /app/packages/streambot && bun run build

# ── prod-deps: production-only node_modules, cached on manifests ────────────
# Inherits base-build: the native trustedDependencies postinstalls run here
# too and need the same toolchain.
FROM base-build AS prod-deps
COPY --parents bunfig.toml packages/discord-video-stream/prebuilds-patched/ ./
COPY --from=manifests /closure/ ./
RUN bun install --frozen-lockfile --production --filter '@shepherdjerred/streambot'
# Bun can skip the .bin links between dependency-cycle members on a cold
# install; complete them so the production tree reproduces.
COPY ci/scripts/images/complete-bin-links.ts /tools/
RUN bun /tools/complete-bin-links.ts node_modules/.bun

# ── voice-models: pinned, checksum-verified local wake + VAD assets ─────────
# Models are fetched only while building the immutable image. Runtime startup
# validates these files and never reaches the network for local activation.
FROM base-build AS voice-models
# Fail-fast shell: the checksum verification pipes echo into sha256sum, and a
# failed producer must fail the build rather than be masked by the consumer.
SHELL ["/bin/bash", "-o", "pipefail", "-c"]
ARG SHERPA_KWS_ARCHIVE_SHA256=f170013b4716e41b62b9bfd809687c207cef798ef9bc6534d524e17af9b6561a
ARG SILERO_VAD_SHA256=9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6
RUN set -e; \
    mkdir -p /opt/streambot/voice; \
    curl -fsSL --retry 5 --retry-all-errors --retry-delay 2 \
      https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01.tar.bz2 \
      -o /tmp/kws.tar.bz2; \
    echo "${SHERPA_KWS_ARCHIVE_SHA256}  /tmp/kws.tar.bz2" | sha256sum -c -; \
    tar -xjf /tmp/kws.tar.bz2 -C /opt/streambot/voice --strip-components=1; \
    rm -f /tmp/kws.tar.bz2 \
      /opt/streambot/voice/encoder-epoch-12-avg-2-chunk-16-left-64.onnx \
      /opt/streambot/voice/decoder-epoch-12-avg-2-chunk-16-left-64.onnx \
      /opt/streambot/voice/joiner-epoch-12-avg-2-chunk-16-left-64.onnx \
      /opt/streambot/voice/keywords.txt \
      /opt/streambot/voice/keywords_raw.txt; \
    curl -fsSL --retry 5 --retry-all-errors --retry-delay 2 \
      https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx \
      -o /opt/streambot/voice/silero_vad.onnx; \
    echo "${SILERO_VAD_SHA256}  /opt/streambot/voice/silero_vad.onnx" | sha256sum -c -
COPY packages/streambot/assets/voice/ /opt/streambot/voice/

# Small local-output target used by the macOS voice probe preparation command.
FROM scratch AS voice-model-export
COPY --from=voice-models /opt/streambot/voice/ /

# ── runtime: ffmpeg/VAAPI stack + COPY-only app layers — no compilers ───────
FROM base AS runtime
# Unpinned on purpose: Debian/Ubuntu drop superseded point releases from the
# archive, so an exact `pkg=version` pin turns every upstream security respin
# into a build failure here. Reproducibility would need a snapshot archive, not
# a version pin. Acknowledged per-site so a NEW unpinned install still fails.
# hadolint ignore=DL3008
RUN set -e; \
    if [ -f /etc/apt/sources.list.d/debian.sources ]; then \
      sed -i 's/^Components: main.*/Components: main contrib non-free non-free-firmware/' /etc/apt/sources.list.d/debian.sources; \
    fi; \
    if [ -f /etc/apt/sources.list ]; then \
      sed -i 's/ main$/ main contrib non-free non-free-firmware/' /etc/apt/sources.list; \
    fi; \
    apt-get update -qq; \
    apt-get install -y -qq --no-install-recommends \
      ca-certificates curl python3 \
      ffmpeg libva2 libva-drm2 vainfo; \
    if [ "$(dpkg --print-architecture)" = "amd64" ]; then \
      apt-get install -y -qq --no-install-recommends intel-media-va-driver-non-free; \
    fi; \
    rm -rf /var/lib/apt/lists/* /var/log/apt/* /var/log/dpkg.log /var/log/alternatives.log /var/cache/ldconfig/aux-cache

# yt-dlp standalone binary from the release CDN (rate-limit-proof, SHA-verified),
# installed at the config-default path /usr/local/bin/yt-dlp. Per-arch asset,
# pinned checksum, retries. Independent of the app layers below.
# renovate: datasource=github-releases depName=yt-dlp/yt-dlp
ARG YT_DLP_VERSION=2026.12.06
RUN set -e; \
    arch="$(dpkg --print-architecture)"; \
    if [ "$arch" = "amd64" ]; then asset=yt-dlp_linux; \
    elif [ "$arch" = "arm64" ]; then asset=yt-dlp_linux_aarch64; \
    else echo "unsupported architecture: $arch" >&2; exit 1; fi; \
    base="https://github.com/yt-dlp/yt-dlp/releases/download/${YT_DLP_VERSION}"; \
    curl -fsSL --retry 5 --retry-all-errors --retry-delay 2 "$base/$asset" -o "/tmp/$asset"; \
    curl -fsSL --retry 5 --retry-all-errors --retry-delay 2 "$base/SHA2-256SUMS" -o /tmp/SHA2-256SUMS; \
    (cd /tmp && sha256sum -c --ignore-missing SHA2-256SUMS); \
    install -D -m 0755 "/tmp/$asset" /usr/local/bin/yt-dlp; \
    rm -f "/tmp/$asset" /tmp/SHA2-256SUMS

# YouTube now 403s the android_vr client yt-dlp used to reach for a muxed
# (single-file, video+audio) format, and every other default client (web,
# mweb, ios, tv*, visionos) only offers split video-only/audio-only streams —
# so `-f best` (what ytdlp.ts requests) fails outright without this. android
# is the one client left that still serves a working muxed stream; ios/web
# are kept as fallbacks. yt-dlp reads /etc/yt-dlp.conf automatically.
RUN printf '%s\n' '--extractor-args "youtube:player_client=android,ios,web"' \
      > /etc/yt-dlp.conf

# Production node_modules + closure manifests. The isolated-linker tree uses
# relative symlinks (store at node_modules/.bun), so copying the install root
# between same-rooted stages is safe. The root install inputs stay behind: they
# change with unrelated packages and nothing reads them at runtime. Kept BEFORE
# the source COPY so a source edit doesn't re-push this layer.
COPY --from=prod-deps --exclude=package.json --exclude=bun.lock --exclude=bunfig.toml --exclude=patches /app/ /app/

# Scoped source closure + the built dists from the build stage. The canonical
# evaluation corpus is intentionally excluded from production layers.
# config/feature-flags export straight from `src/*.ts` and the isolated linker
# installs them as symlinks into these directories, so their source has to be
# present or the bot dies at boot with "Cannot find module".
COPY --exclude=packages/streambot/test/fixtures/voice-corpus \
  --exclude=packages/streambot/test/web \
  --exclude=packages/streambot/e2e/web-local.ts --parents \
  tsconfig.base.json \
  packages/streambot \
  packages/discord-stream-lifecycle \
  packages/discord-video-stream \
  packages/voice-assistant \
  packages/config \
  packages/analytics-client \
  packages/bugsink-config \
  packages/text \
  packages/feature-flags \
  packages/llm-models \
  packages/llm-observability \
  packages/agent-identity \
  packages/s3-signed-request \
  packages/llm-runtime \
  ./
COPY --from=build /app/packages/discord-stream-lifecycle/dist packages/discord-stream-lifecycle/dist
COPY --from=build /app/packages/discord-video-stream/dist packages/discord-video-stream/dist
COPY --from=build /app/packages/llm-models/dist packages/llm-models/dist
COPY --from=build /app/packages/streambot/dist/web packages/streambot/dist/web
COPY --from=voice-models /opt/streambot/voice /opt/streambot/voice

ARG VERSION=dev
ARG GIT_SHA=unknown
ENV VERSION=${VERSION}
ENV GIT_SHA=${GIT_SHA}
ENV NODE_ENV=production
LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"

# Run from the package dir so Bun resolves this package's tsconfig / imports map.
WORKDIR /app/packages/streambot
CMD ["bun", "src/index.ts"]

FROM runtime AS voice-smoke
# Model loading runs as the non-root deploy uid. The final image copies its
# sentinel, making this stage a required dependency of every production build.
USER 1000:1000
ENV HOME=/tmp
RUN bun scripts/web-image-smoke.ts
RUN VOICE_ASSISTANT_ENABLED=true \
    LLM_GATEWAY_URL=http://llm-gateway.llm-gateway.svc.cluster.local:7480 \
    LLM_GATEWAY_API_KEY=image-smoke-not-used \
    VOICE_ASSETS_DIR=/opt/streambot/voice \
    bun scripts/voice-model-smoke.ts \
    && touch /tmp/voice-model-smoke-passed

FROM runtime AS smoke
# The general app smoke harness ships in CI context only and never reaches the
# pushed image. Restore the full development dependency tree only in this stage
# because the integration suite runs Vitest, while the runtime image stays
# production-only. Depend on voice-smoke so explicit smoke builds prove both.
COPY --from=deps /app/ /app/
COPY vitest.config.ts /app/vitest.config.ts
COPY --from=voice-smoke /tmp/voice-model-smoke-passed /tmp/voice-model-smoke-passed
COPY ci/scripts/images/smoke-app-in-image.ts /app/ci/scripts/images/smoke-app-in-image.ts
ARG SMOKE_TARGET=streambot
ENV CI_IMAGE_SMOKE_TARGET=${SMOKE_TARGET}
# Vitest's forks pool persists transformed modules in the workspace
# node_modules/.vitest-cache. deps owns that tree as root, and this stage
# runs as the deploy uid, so the cache directory has to exist for that user
# or the first suite that writes it dies with EACCES.
RUN mkdir -p /app/node_modules/.vitest-cache \
    && chown 1000:1000 /app/node_modules/.vitest-cache
USER 1000:1000
ENV HOME=/tmp
# The real-ffmpeg integration suite belongs to this stage and only this stage.
# It needs the runtime rootfs (ffmpeg + libass + zimg + fonts) AND a Vitest
# runner, and the published image deliberately carries no development
# dependencies — so it cannot run from the shared harness, which also executes
# against the pushed digest (ci/application-image-smoke.Dockerfile).
RUN mkdir -p /tmp/videos \
    && cd /app/packages/streambot \
    && bun run test:integration
RUN bun /app/ci/scripts/images/smoke-app-in-image.ts

FROM runtime AS image
# Corpus evaluation is deliberately NOT a build dependency: it is a multi-hour acceptance
# measurement, run by an operator inside this image (see the voice wiki reference) with its
# report committed to voice-training/reports/. The build gate is the two-runtime smoke above.
COPY --from=voice-smoke /tmp/voice-model-smoke-passed /opt/streambot/voice/.image-smoke-passed
