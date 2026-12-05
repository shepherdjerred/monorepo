# syntax=docker/dockerfile:1-labs@sha256:36366b12c1dffb228bb25e9feffb73707b93388f084f4927d2b7686dba29e76a
# SpaghettiKart native build stage for Arcade (`docker-bake.json` target
# `_arcade-spaghetti`, consumed by `packages/arcade/Dockerfile`). Build context
# is the REPO ROOT.
#
# Runs the native SpaghettiKart port of MK64 as a child process, rendering with
# OpenGL through Mesa (the iGPU when present, llvmpipe otherwise). The standalone
# Mario Kart image and frontend were retired in favor of `packages/arcade`.

# ---------------------------------------------------------------------------
# Stage 1 — compile the game: the native SpaghettiKart port.
# The pinned upstream commit (spaghetti-src/upstream.json) is cloned and our
# host-bridge patches are applied, exactly the inputs and steps of
# scripts/build-spaghetti.ts, which builds the same thing locally. The upstream
# source is never committed. Built on the runtime's base image so the binary
# links against the libraries the runtime installs below.
#
# Not Renovate-managed on purpose: a new pin needs the patch series regenerated
# against it (spaghetti-src/PATCHES.md), so bumps are deliberate edits.
#
# Only build output leaves this stage. The ROM-derived mk64.o2r is NOT built
# here: the backend extracts it from the ROM volume at startup, into the saves
# volume, with the Torch binary and inputs staged below.
# ---------------------------------------------------------------------------
FROM oven/bun:1.4.5@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18 AS spaghetti-builder

# Toolchain plus the libraries upstream's Linux build takes from the system.
# Unpinned on purpose: Debian/Ubuntu drop superseded point releases from the
# archive, so an exact `pkg=version` pin turns every upstream security respin
# into a build failure here. Acknowledged per-site so a NEW unpinned install
# still fails.
# hadolint ignore=DL3008
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates git patch jq g++ cmake ninja-build pkg-config python3 \
    libsdl2-dev libsdl2-net-dev libpng-dev libzip-dev zipcmp zipmerge ziptool \
    nlohmann-json3-dev libtinyxml2-dev libspdlog-dev libfmt-dev libboost-dev \
    libopengl-dev libgl-dev libegl-dev libglew-dev libogg-dev libvorbis-dev \
    libbz2-dev zlib1g-dev \
  && rm -rf /var/lib/apt/lists/*

SHELL ["/bin/bash", "-o", "pipefail", "-c"]
COPY packages/discord-plays-mario-kart/spaghetti-src /spaghetti-src
WORKDIR /src
RUN repo="$(jq -r .repository /spaghetti-src/upstream.json)" \
  && commit="$(jq -r .commit /spaghetti-src/upstream.json)" \
  && git init -q . \
  && git remote add origin "$repo" \
  && git fetch -q --depth=1 origin "$commit" \
  && git checkout -q --detach FETCH_HEAD \
  && jq -r '.submodules[]' /spaghetti-src/upstream.json \
    | xargs git submodule update --init --depth 50 \
  && for p in /spaghetti-src/patches/*.patch; do \
    echo "applying $p"; patch -p1 --no-backup-if-mismatch < "$p"; \
  done

# GenerateO2R builds spaghetti.o2r (the port's own assets, from source); on
# Linux it is not a dependency of the default target.
RUN cmake -H. -Bbuild -GNinja -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_POLICY_VERSION_MINIMUM=3.5 -DENABLE_VCPKG=OFF \
  && cmake --build build \
  && cmake --build build --target GenerateO2R

# The install the backend loads (engine/spaghetti/install.ts): the game, its
# engine archive, Torch, Torch's extraction inputs, the name-label font
# (Montserrat, SIL OFL, from the port's own assets), and install.json.
RUN mkdir -p /out/torch-inputs/include /out/torch-inputs/meta /out/fonts \
  && cp build/Spaghettify build/spaghetti.o2r /out/ \
  && cp build/TorchExternal/src/TorchExternal-build/torch /out/torch \
  && strip --strip-unneeded /out/Spaghettify /out/torch \
  && cp -r config.yml yamls /out/torch-inputs/ \
  && cp include/defines.h /out/torch-inputs/include/ \
  && cp meta/mods.toml /out/torch-inputs/meta/ \
  && cp assets/fonts/Montserrat-Regular.ttf /out/fonts/ \
  && jq -n \
    --arg commit "$(git rev-parse HEAD)" \
    --arg romSha1 "$(jq -r .romSha1 /spaghetti-src/upstream.json)" \
    '{binary: "Spaghettify", engineArchive: "spaghetti.o2r", torch: "torch", torchInputs: "torch-inputs", labelFont: "fonts/Montserrat-Regular.ttf", commit: $commit, romSha1: $romSha1}' \
    > /out/install.json
