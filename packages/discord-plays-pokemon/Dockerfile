# syntax=docker/dockerfile:1-labs@sha256:36366b12c1dffb228bb25e9feffb73707b93388f084f4927d2b7686dba29e76a
# Headless Discord Plays Pokémon. Build context is the REPO ROOT (single Bun
# workspace, one root bun.lock, isolated linker, workspace:* deps). Built via
# `bun run docker:build` in packages/discord-plays-pokemon/packages/backend
# (which passes `-f ../../Dockerfile ../../../..`).
#
# Runs pokeemerald-wasm entirely in Bun, renders frames in software, and streams
# to Discord over the voice UDP path. No X server, no browser, no GPU.
#
# Multi-stage on the Bun side too: deps does a full (dev-inclusive) install to
# feed the dist/frontend builds; prod-deps installs the production-only backend
# closure; runtime COPYs the prod tree, the scoped source closure, the wasm,
# and the built artifacts — it never runs `bun install`. Dev dependencies and
# the rest of the monorepo source never reach the final image, and the source
# layer only invalidates when a closure package changes — not on every repo
# commit.

# ---------------------------------------------------------------------------
# Stage 1 — build pokeemerald.wasm from source.
# ottohg/pokeemerald-wasm at a pinned commit + our checked-in export patch.
# The committed asset is gitignored, so it MUST be produced here (mirrors
# scripts/build-wasm.ts). The build uses clang wasm32-unknown-unknown + wasm-ld
# (LLVM, NOT emscripten): trixie's clang-19 produces a Bun-loadable binary
# (bookworm's clang-14 does not).
# ---------------------------------------------------------------------------
FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS wasm-builder

# Pinned commit of ottohg/pokeemerald-wasm. Kept in sync with the OTTOHG_SHA in
# packages/discord-plays-pokemon/scripts/build-wasm.ts (the single source of
# truth; Renovate's git-refs manager advances both).
ENV OTTOHG_REPO=https://github.com/ottohg/pokeemerald-wasm.git
# renovate: datasource=git-refs depName=pokeemerald-source branch=master
ENV OTTOHG_SHA=c101be5ac2ae53c5d18ee063f16eeeda751639f8

# Toolchain: modern LLVM for wasm32 clang + wasm-ld, build-essential for the
# decomp host tools, libpng/zlib + pkg-config for gbagfx, python3 + uv for the
# sound-data tooling.
# renovate: datasource=pypi depName=uv
ARG UV_VERSION=0.13.10
# Unpinned on purpose: Debian/Ubuntu drop superseded point releases from the
# archive, so an exact `pkg=version` pin turns every upstream security respin
# into a build failure here. Reproducibility would need a snapshot archive, not
# a version pin. Acknowledged per-site so a NEW unpinned install still fails.
# hadolint ignore=DL3008
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    clang lld llvm build-essential libpng-dev zlib1g-dev pkg-config \
    git make ca-certificates python3 python3-pip \
  && pip3 install --break-system-packages --no-cache-dir "uv==${UV_VERSION}" \
  && uv --version \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /src
# Clone the pinned fork (shallow fetch of the exact commit).
RUN git clone --no-checkout "$OTTOHG_REPO" . \
  && git fetch --depth=1 origin "$OTTOHG_SHA" \
  && git checkout --detach "$OTTOHG_SHA"

# Apply our export patch (the four extra game-state exports symbols.ts reads).
COPY packages/discord-plays-pokemon/wasm-src/patches /patches
RUN set -e; for p in /patches/*.patch; do \
    echo "applying $p"; patch -p1 --no-backup-if-mismatch < "$p"; \
  done

# The Makefile only builds map headers as a side effect of the GBA `maps.o`
# recipe (which the wasm target never runs), so drive mapjson ourselves —
# mirrors scripts/build-wasm.ts.
RUN make tools \
  && tools/mapjson/mapjson groups emerald data/maps/map_groups.json data/maps include \
  && tools/mapjson/mapjson layouts emerald data/layouts/layouts.json data/layouts include \
  && for d in data/maps/*/; do \
       n=$(basename "$d"); \
       [ "$n" = _unused ] && continue; \
       [ -f "$d/map.json" ] || continue; \
       tools/mapjson/mapjson map emerald "$d/map.json" data/layouts/layouts.json "$d"; \
     done

# Compile the wasm, then fail fast if the artifact is implausibly small
# (the real binary is ~14 MB).
RUN WASM_CC=clang WASM_LD=wasm-ld make wasm \
  && test "$(wc -c < build/wasm/pokeemerald.wasm)" -gt 10000000

# ---------------------------------------------------------------------------
# Bun stages.
# ---------------------------------------------------------------------------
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
  ci/scripts/selectors/select-image-targets-lockfile.ts \
  /tools/
RUN bun /tools/ci/scripts/images/workspace-manifests.ts /workspace /closure \
  '@discord-plays-pokemon/*' '@discord-plays-pokemon/backend'

# ── deps: full install (dev deps) — feeds the artifact builds below ─────────
# trustedDependencies (node-datachannel, node-av, sharp) run their native
# postinstalls during the frozen install.
FROM base AS deps
COPY --parents bunfig.toml packages/discord-video-stream/prebuilds-patched/ ./
COPY --from=manifests /closure/ ./
RUN bun install --frozen-lockfile --filter '@discord-plays-pokemon/*'

# ── build: gitignored artifacts (dists + the web UI) ────────────────────────
FROM deps AS build
COPY --parents \
  tsconfig.base.json \
  vitest.config.ts \
  packages/discord-plays-pokemon/packages/backend \
  packages/discord-plays-pokemon/packages/common \
  packages/discord-plays-pokemon/packages/frontend \
  packages/discord-plays-core \
  packages/discord-plays-web \
  packages/loaded \
  packages/bugsink-config \
  packages/text \
  packages/discord-stream-lifecycle \
  packages/discord-video-stream \
  packages/llm-models \
  packages/llm-observability \
  packages/s3-signed-request \
  ./
# Build the workspace deps whose package `main`/exports resolve to a gitignored
# `dist/` — consumers crash at startup with `Cannot find module` otherwise.
# discord-stream-lifecycle is load-bearing (consumed as compiled JS from the
# nested backend); llm-models' catalog resolves to dist too.
RUN cd packages/discord-stream-lifecycle && bun run build \
  && cd /app/packages/llm-models && bun run build
# Build the web UI served by the backend (web.assets). Expose the release to
# Vite BEFORE the build so the SPA's Bugsink client tags events with `release`.
ENV VITE_BUGSINK_RELEASE=dev
RUN cd packages/discord-plays-pokemon/packages/frontend && bun run build

# ── wasm-abi-test: prove the patched engine bridge against the real artifact ─
# The source test may skip on a plain checkout because the generated binary is
# intentionally gitignored. This stage makes the artifact present and is the
# source for the runtime COPY below, so an image build cannot bypass the ABI
# regression test. Arcade's image build copies /wasm-abi-passed from this stage
# (its `arcade-emerald-abi` context), so the bridge Arcade imports is proven
# against the real artifact on every Arcade build.
FROM build AS wasm-abi-test
COPY --from=wasm-builder /src/build/wasm/pokeemerald.wasm \
  /app/packages/discord-plays-pokemon/packages/backend/assets/pokeemerald.wasm
RUN cd /app/packages/discord-plays-pokemon/packages/backend && \
  bun --no-install --bun vitest --config ../../../../vitest.config.ts run \
  src/emulator/emulator-symbols.integration.test.ts \
  src/emulator/audio/audio-fingerprint.test.ts && \
  touch /wasm-abi-passed

# ── prod-deps: production-only node_modules, cached on manifests ────────────
FROM base AS prod-deps
COPY --parents bunfig.toml packages/discord-video-stream/prebuilds-patched/ ./
COPY --from=manifests /closure/ ./
RUN bun install --frozen-lockfile --production --filter '@discord-plays-pokemon/backend'
# Bun can skip the .bin links between dependency-cycle members on a cold
# install; complete them so the production tree reproduces.
COPY ci/scripts/images/complete-bin-links.ts /tools/
RUN bun /tools/complete-bin-links.ts node_modules/.bun

# ── runtime: system deps + CLIs + COPY-only app layers ──────────────────────
FROM base AS runtime

# System deps:
# - ffmpeg: discord-video-stream (fluent-ffmpeg) encodes the rawvideo frame feed.
# - libvips: native lib for sharp (transitive dep of discord-video-stream).
# - Intel VAAPI stack (libva + iHD driver): h264_vaapi hardware encoding on an
#   Intel iGPU. iHD lives in Debian non-free (enabled below) and is amd64-only;
#   software libx264 is the fallback when the device/driver is absent.
# Unpinned on purpose: Debian/Ubuntu drop superseded point releases from the
# archive, so an exact `pkg=version` pin turns every upstream security respin
# into a build failure here. Reproducibility would need a snapshot archive, not
# a version pin. Acknowledged per-site so a NEW unpinned install still fails.
# hadolint ignore=DL3008
RUN set -e; \
  if [ -f /etc/apt/sources.list.d/debian.sources ]; then sed -i "s/^Components: main.*/Components: main contrib non-free non-free-firmware/" /etc/apt/sources.list.d/debian.sources; fi; \
  apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg libvips42 ca-certificates libva2 libva-drm2 vainfo \
  && if [ "$(dpkg --print-architecture)" = "amd64" ]; then apt-get install -y --no-install-recommends intel-media-va-driver-non-free; fi \
  && rm -rf /var/lib/apt/lists/* /var/log/apt/* /var/log/dpkg.log /var/log/alternatives.log /var/cache/ldconfig/aux-cache

WORKDIR /app

# Production node_modules + closure manifests. The isolated-linker tree uses
# relative symlinks (store at node_modules/.bun), so copying the install root
# between same-rooted stages is safe. The root install inputs stay behind: they
# change with unrelated packages and nothing reads them at runtime. Kept BEFORE
# the source COPY so a source edit doesn't re-push this layer.
COPY --from=prod-deps --exclude=package.json --exclude=bun.lock --exclude=bunfig.toml --exclude=patches /app/ /app/

# Scoped source closure. wasm-src and the frontend source are build inputs
# only — the compiled wasm and the built web UI are COPY'd from their stages
# below.
COPY --parents \
  tsconfig.base.json \
  packages/discord-plays-pokemon/AGENTS.md \
  packages/discord-plays-pokemon/config.example.toml \
  packages/discord-plays-pokemon/knowledge \
  packages/discord-plays-pokemon/.agents \
  packages/discord-plays-pokemon/packages/backend \
  packages/discord-plays-pokemon/packages/common \
  packages/discord-plays-core \
  packages/bugsink-config \
  packages/text \
  packages/discord-stream-lifecycle \
  packages/discord-video-stream \
  packages/llm-models \
  packages/llm-observability \
  packages/s3-signed-request \
  ./

# Keep the deployed Codex instruction surface identical to the benchmark
# runtime overlay. Also fail the image build if the generated knowledge corpus
# or dynamically discovered skills are omitted from the scoped source closure.
ENV POKEMON_KNOWLEDGE_ROOT=/app/packages/discord-plays-pokemon/knowledge
RUN test -s packages/discord-plays-pokemon/AGENTS.md \
  && test -d "$POKEMON_KNOWLEDGE_ROOT" \
  && test -n "$(find "$POKEMON_KNOWLEDGE_ROOT" -type f -print -quit)" \
  && test -d packages/discord-plays-pokemon/.agents/skills \
  && test -n "$(find packages/discord-plays-pokemon/.agents/skills -mindepth 2 -maxdepth 2 -type f -name SKILL.md -print -quit)"

# Built artifacts from the build stage.
COPY --from=build /app/packages/discord-stream-lifecycle/dist packages/discord-stream-lifecycle/dist
COPY --from=build /app/packages/llm-models/dist packages/llm-models/dist
COPY --from=build /app/packages/discord-plays-pokemon/packages/frontend/dist packages/discord-plays-pokemon/packages/frontend/dist

# Make the goal-mode control CLI available to operators and spawned Codex loops.
RUN install -D -m 0755 \
    packages/discord-plays-pokemon/packages/backend/src/goal/control/pokemonctl-entrypoint.sh \
    /usr/local/bin/pokemonctl \
  && install -D -m 0644 \
    packages/discord-plays-pokemon/packages/backend/src/goal/control/pokemonctl-output.ts \
    /usr/local/bin/pokemonctl-output.ts \
  && pokemonctl --help

# Stage the from-source wasm where the emulator expects it (relative to the
# inner-monorepo root the app runs from).
COPY --from=wasm-abi-test /app/packages/discord-plays-pokemon/packages/backend/assets/pokeemerald.wasm \
  /app/packages/discord-plays-pokemon/packages/backend/assets/pokeemerald.wasm

# Version/revision metadata as build args so CI can bake the real build number +
# commit SHA (`--build-arg VERSION=… --build-arg GIT_SHA=…`); the `dev`/`unknown`
# defaults keep a plain `docker run` bootable.
ENV NODE_ENV=production
LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"
ARG VERSION=dev
ARG GIT_SHA=unknown
ENV VERSION=${VERSION}
ENV GIT_SHA=${GIT_SHA}

# Run from the inner-monorepo root so getConfig()/emulator resolve config.toml,
# packages/backend/assets/pokeemerald.wasm, and saves/ relative to CWD.
WORKDIR /app/packages/discord-plays-pokemon
CMD ["bun", "packages/backend/src/index.ts"]

FROM runtime AS smoke
# The smoke harness ships in CI context only — the scoped source COPY
# excludes ci/, so stage it here (never in the pushed image stage).
COPY ci/scripts/images/smoke-app-in-image.ts /app/ci/scripts/images/smoke-app-in-image.ts
ARG SMOKE_TARGET=discord-plays-pokemon
ENV CI_IMAGE_SMOKE_TARGET=${SMOKE_TARGET}
# The smoke harness writes its temporary config at the application's normal
# CWD. Prepare that file while this stage is still root, then let the deploy
# uid replace its contents during the actual smoke.
RUN touch /app/packages/discord-plays-pokemon/config.toml \
  && chown 1000:1000 /app/packages/discord-plays-pokemon/config.toml
# Smoke runs as the non-root deploy uid (1000, the app deployment convention),
# never root: a root smoke cannot see uid-1000-only failures — the Prisma
# engines EACCES crash-loop (#1682) passed root smoke and died in prod. HOME
# points at /tmp so any tool cache has a writable target.
USER 1000:1000
ENV HOME=/tmp
RUN bun /app/ci/scripts/images/smoke-app-in-image.ts

FROM runtime AS image
