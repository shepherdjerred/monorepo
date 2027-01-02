# syntax=docker/dockerfile:1-labs@sha256:36366b12c1dffb228bb25e9feffb73707b93388f084f4927d2b7686dba29e76a
# Build with `docker buildx bake arcade`: native game stages are named contexts.
# No disc dumps, translated WASM, or extracted game assets enter this image.
ARG SPAGHETTI_CONTEXT=arcade-spaghetti
ARG DOLPHIN_CONTEXT=arcade-dolphin
ARG EMERALD_ABI_CONTEXT=arcade-emerald-abi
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
  '@arcade/*' '@arcade/backend'

FROM base AS deps
COPY bunfig.toml ./
COPY --from=manifests /closure/install/ ./
RUN bun install --frozen-lockfile --filter '@arcade/*'
COPY --from=manifests /closure/workspaces/ ./

FROM deps AS build
COPY --parents tsconfig.base.json \
  packages/arcade/packages packages/config packages/feature-flags packages/oxlint-config packages/loaded \
  packages/discord-plays-core packages/discord-plays-web \
  packages/discord-plays-mario-kart/packages/backend \
  packages/discord-plays-mario-kart/packages/common \
  packages/discord-plays-pokemon/packages/backend \
  packages/discord-plays-pokemon/packages/common \
  packages/discord-stream-lifecycle packages/discord-user-gateway packages/discord-video-stream \
  packages/llm-models packages/llm-observability packages/s3-signed-request \
  packages/agent-identity packages/errors-config packages/text ./
RUN cd packages/discord-user-gateway && bun run build
RUN cd packages/discord-stream-lifecycle && bun run build
RUN cd packages/llm-models && bun run build
RUN cd packages/discord-plays-mario-kart/packages/common && bun run build
RUN cd packages/discord-plays-mario-kart/packages/backend && bunx --trust prisma generate
RUN cd packages/arcade/packages/common && bun run build
RUN cd packages/oxlint-config && bun run build
ARG VERSION=dev
ENV VITE_RELEASE=${VERSION}
RUN cd packages/arcade/packages/frontend && bun run build

FROM base AS prod-deps
COPY bunfig.toml ./
COPY --from=manifests /closure/install/ ./
RUN bun install --frozen-lockfile --production --filter '@arcade/backend'
# Bun can skip the .bin links between dependency-cycle members on a cold
# install; complete them so the production tree reproduces.
COPY ci/scripts/images/complete-bin-links.ts /tools/
RUN bun /tools/complete-bin-links.ts node_modules/.bun
COPY --from=manifests /closure/workspaces/ ./

FROM ${SPAGHETTI_CONTEXT} AS native-spaghetti
FROM ${DOLPHIN_CONTEXT} AS native-dolphin
# The Emerald engine bridge's ABI tests pass against the real pokeemerald.wasm;
# only their marker enters this image, never the WASM.
FROM ${EMERALD_ABI_CONTEXT} AS emerald-abi

FROM base AS runtime
# apt-snapshot.sh pins every package to one dated archive.
# Intel VAAPI is amd64-only.
# hadolint ignore=DL3008
RUN --mount=type=bind,source=ci/scripts/apt-snapshot.sh,target=/tmp/apt-snapshot.sh \
    sed -i 's/^Components: main.*/Components: main contrib non-free non-free-firmware/' /etc/apt/sources.list.d/debian.sources \
  && bash /tmp/apt-snapshot.sh && apt-get update \
  && apt-get install -y --no-install-recommends \
    chromium ffmpeg libvips42 fontconfig ca-certificates libva2 libva-drm2 \
    intel-media-va-driver-non-free libvulkan1 mesa-vulkan-drivers \
    libsdl2-2.0-0 libopengl0 libzip5 libtinyxml2-11 libspdlog1.15 libfmt10 \
    libgl1 libegl1 libegl-mesa0 libgl1-mesa-dri libgbm1 \
    libudev1 libevdev2 libusb-1.0-0 libhidapi-hidraw0 libhidapi-libusb0 \
    libcurl4t64 liblzma5 libbz2-1.0 libzstd1 liblzo2-2 libpng16-16t64 \
  && rm -rf /var/lib/apt/lists/* /var/log/apt/* /var/log/dpkg.log /var/log/alternatives.log /var/cache/ldconfig/aux-cache
COPY --from=prod-deps --exclude=package.json --exclude=bun.lock --exclude=bunfig.toml --exclude=patches /app/ /app/
COPY --parents tsconfig.base.json \
  packages/arcade/config.example.toml packages/arcade/packages/backend \
  packages/arcade/packages/common packages/config packages/feature-flags \
  packages/discord-plays-core \
  packages/discord-plays-mario-kart/packages/backend \
  packages/discord-plays-mario-kart/packages/common \
  packages/discord-plays-pokemon/packages/backend \
  packages/discord-plays-pokemon/packages/common \
  packages/discord-plays-pokemon/AGENTS.md packages/discord-plays-pokemon/knowledge \
  packages/discord-plays-pokemon/.agents \
  packages/discord-stream-lifecycle packages/discord-user-gateway packages/discord-video-stream \
  packages/llm-models packages/llm-observability packages/s3-signed-request \
  packages/agent-identity packages/errors-config packages/text ./
# Prisma's CLI records per-run state under $HOME; keep it out of the layer.
RUN cd packages/discord-plays-mario-kart/packages/backend && CHECKPOINT_DISABLE=1 bunx --trust prisma generate \
 && rm -rf "$HOME/.cache/checkpoint-nodejs" "$HOME/.config/prisma-nodejs"
COPY --from=build /app/packages/discord-user-gateway/dist packages/discord-user-gateway/dist
COPY --from=build /app/packages/discord-stream-lifecycle/dist packages/discord-stream-lifecycle/dist
COPY --from=build /app/packages/llm-models/dist packages/llm-models/dist
COPY --from=build /app/packages/discord-plays-mario-kart/packages/common/dist packages/discord-plays-mario-kart/packages/common/dist
COPY --from=build /app/packages/discord-plays-mario-kart/packages/backend/generated packages/discord-plays-mario-kart/packages/backend/generated
COPY --from=build /app/packages/arcade/packages/common/dist packages/arcade/packages/common/dist
COPY --from=build /app/packages/arcade/packages/frontend/dist packages/arcade/packages/frontend/dist
COPY --from=native-spaghetti /out packages/discord-plays-mario-kart/packages/backend/assets/spaghettikart
COPY --from=native-dolphin /opt/dolphin /opt/dolphin
COPY --from=emerald-abi /wasm-abi-passed /opt/arcade/emerald-wasm-abi-passed
RUN install -D -m 0755 packages/discord-plays-pokemon/packages/backend/src/goal/control/pokemonctl-entrypoint.sh /usr/local/bin/pokemonctl \
  && install -D -m 0644 packages/discord-plays-pokemon/packages/backend/src/goal/control/pokemonctl-output.ts /usr/local/bin/pokemonctl-output.ts \
  && ldd /opt/dolphin/bin/dolphin-emu-nogui > /tmp/dolphin-libraries \
  && cat /tmp/dolphin-libraries \
  && ! grep -q 'not found' /tmp/dolphin-libraries
ENV NODE_ENV=production
ENV POKEMON_KNOWLEDGE_ROOT=/app/packages/discord-plays-pokemon/knowledge
ENV HOME=/tmp
ARG VERSION=dev
ARG GIT_SHA=unknown
ENV VERSION=${VERSION}
ENV GIT_SHA=${GIT_SHA}
LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"
WORKDIR /app/packages/arcade
USER 1000:1000
CMD ["bun", "packages/backend/src/index.ts"]

FROM runtime AS smoke
RUN test -s packages/common/dist/browser/browser.js \
  && test -s packages/frontend/dist/index.html \
  && test -x /opt/dolphin/bin/dolphin-emu-nogui \
  && chromium --version \
  && cd packages/backend \
  && bun -e 'await import("@arcade/common/catalog.ts"); await import("@discord-plays-mario-kart/backend/database/index.ts"); await import("@discord-plays-pokemon/backend/lifecycle/pokemon-driver.ts");'

FROM runtime AS image
