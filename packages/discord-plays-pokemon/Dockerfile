# syntax=docker/dockerfile:1-labs@sha256:36366b12c1dffb228bb25e9feffb73707b93388f084f4927d2b7686dba29e76a
# Pokémon Emerald WASM build + ABI gate for Arcade (`docker-bake.json` target
# `_arcade-emerald-abi`, consumed by `packages/arcade/Dockerfile`). Build context
# is the REPO ROOT (single Bun workspace, one root bun.lock, isolated linker).
#
# Builds `pokeemerald.wasm` from the pinned fork and proves the backend's
# observation/audio ABI integration tests against that real artifact. The
# standalone Pokémon image and frontend were retired in favor of `packages/arcade`.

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
ARG UV_VERSION=0.13.13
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
  packages/ops-model/src/images/image-selection-lockfile.ts \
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

# ── build: gitignored workspace dists needed by wasm-abi-test ───────────────
FROM deps AS build
COPY --parents \
  tsconfig.base.json \
  vitest.config.ts \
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
# Build the workspace deps whose package `main`/exports resolve to a gitignored
# `dist/` — consumers crash at startup with `Cannot find module` otherwise.
# discord-stream-lifecycle is load-bearing (consumed as compiled JS from the
# nested backend); llm-models' catalog resolves to dist too.
RUN cd packages/discord-stream-lifecycle && bun run build \
  && cd /app/packages/llm-models && bun run build

# ── wasm-abi-test: prove the patched engine bridge against the real artifact ─
# The source test may skip on a plain checkout because the generated binary is
# intentionally gitignored. Arcade's image build copies /wasm-abi-passed from
# this stage (its `arcade-emerald-abi` context), so the bridge Arcade imports is
# proven against the real artifact on every Arcade build.
FROM build AS wasm-abi-test
COPY --from=wasm-builder /src/build/wasm/pokeemerald.wasm \
  /app/packages/discord-plays-pokemon/packages/backend/assets/pokeemerald.wasm
RUN cd /app/packages/discord-plays-pokemon/packages/backend && \
  bun --no-install --bun vitest --config ../../../../vitest.config.ts run \
  src/emulator/emulator-symbols.integration.test.ts \
  src/emulator/audio/audio-fingerprint.test.ts && \
  touch /wasm-abi-passed
