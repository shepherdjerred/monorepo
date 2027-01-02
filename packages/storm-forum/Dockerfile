# syntax=docker/dockerfile:1-labs@sha256:36366b12c1dffb228bb25e9feffb73707b93388f084f4927d2b7686dba29e76a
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
  '@shepherdjerred/storm-forum'

FROM base AS bun
COPY --parents bunfig.toml ./
COPY --from=manifests /closure/install/ ./
RUN bun install --frozen-lockfile --production --filter '@shepherdjerred/storm-forum'
# Bun can skip the .bin links between dependency-cycle members on a cold
# install; complete them so the production tree reproduces.
COPY ci/scripts/images/complete-bin-links.ts /tools/
RUN bun /tools/complete-bin-links.ts node_modules/.bun
COPY --from=manifests /closure/workspaces/ ./
COPY packages/storm-theme /app/packages/storm-theme
COPY packages/text /app/packages/text
COPY packages/the-storm/public-status.json /app/packages/the-storm/public-status.json
RUN bun /app/packages/storm-theme/scripts/generate.ts --check && bun build /app/packages/storm-theme/src/browser.ts --target browser --minify --outdir /app/packages/storm-theme/dist

FROM php:8.6.1-fpm-bookworm@sha256:fe7829b20fac2aa8cf4465eb1f8405f786ed6d597fba7e53040c0c74de3225fd AS runtime
# apt-snapshot.sh pins every package to one dated archive.
# PHP 8.6 images no longer compile in mbstring (docker-library/php#1654), which
# XenForo requires. Its Oniguruma-backed regex functions are deprecated in 8.6
# and unused, so build it without them.
# hadolint ignore=DL3008
RUN --mount=type=bind,source=ci/scripts/apt-snapshot.sh,target=/tmp/apt-snapshot.sh \
    bash /tmp/apt-snapshot.sh && apt-get update && apt-get install -y --no-install-recommends libfreetype6-dev libjpeg62-turbo-dev libpng-dev libzip-dev libicu-dev unzip ca-certificates \
    && docker-php-ext-configure gd --with-freetype --with-jpeg \
    && docker-php-ext-configure mbstring --disable-mbregex \
    && docker-php-ext-install -j2 gd mysqli zip intl exif mbstring \
    && rm -rf /var/lib/apt/lists/* /var/log/apt/* /var/log/dpkg.log /var/log/alternatives.log /var/cache/ldconfig/aux-cache \
    && mkdir -p /app/forum /var/lib/storm-forum /tmp/storm-forum \
    && chown -R 1000:1000 /app /var/lib/storm-forum /tmp/storm-forum
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
COPY --from=bun /app/node_modules /app/node_modules
COPY --from=bun /app/packages /app/packages
COPY packages/config/src /app/packages/config/src
COPY packages/feature-flags/src /app/packages/feature-flags/src
COPY packages/errors-config/src /app/packages/errors-config/src
COPY packages/errors-config/contracts/scrub-cases.json /app/packages/errors-config/contracts/scrub-cases.json
COPY packages/ops-model/src /app/packages/ops-model/src
# The PHP formatter and PHPStan are development tools; their files, and the
# XenForo declarations PHPStan reads, stay out of the image.
COPY --exclude=composer.json --exclude=composer.lock --exclude=.php-cs-fixer.dist.php \
  --exclude=phpstan.neon --exclude=phpstan-baseline.neon --exclude=stubs \
  packages/storm-forum /opt/storm-forum
RUN ln -s /app/packages/storm-forum/node_modules /opt/storm-forum/node_modules \
    && ln -s /app/packages/storm-theme /opt/storm-theme
RUN bun build /opt/storm-forum/browser/minecraft.ts --target browser --minify --outfile /opt/storm-forum/dist/minecraft.js \
    && bun build /opt/storm-forum/browser/keyboard.ts --target browser --minify --external ./errors.js --outfile /opt/storm-forum/dist/keyboard.js \
    && bun build /opt/storm-forum/browser/errors.ts --target browser --minify --outfile /opt/storm-forum/dist/errors.js
COPY packages/storm-forum/runtime/php.ini /usr/local/etc/php/conf.d/storm.ini
COPY packages/storm-forum/runtime/fpm.conf /usr/local/etc/php-fpm.conf
# Build identity rides in ENV like every application image, where the release
# fingerprint excludes it; a label carrying it would make every rebuild of
# unchanged content look like a new artifact.
ARG VERSION=dev
ARG GIT_SHA=unknown
ENV VERSION=${VERSION} GIT_SHA=${GIT_SHA}
LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo" \
      red.sjer.delivery.forum-recovery="storm-forum-recovery/v1"
WORKDIR /opt/storm-forum
USER 1000:1000
CMD ["php-fpm", "--nodaemonize", "--force-stderr", "--fpm-config", "/usr/local/etc/php-fpm.conf"]

FROM runtime AS smoke
RUN bun scripts/runtime-smoke.ts

FROM runtime AS image
