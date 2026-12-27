# syntax=docker/dockerfile:1-labs@sha256:36366b12c1dffb228bb25e9feffb73707b93388f084f4927d2b7686dba29e76a
# Pre-baked Home Assistant custom components and frontend plugins.
#
# Downloads, SHA-256 verifies, extracts, patches, and pre-compresses all 10
# pinned HA custom components at CI image-build time so Home Assistant's init
# container runs completely offline with `readOnlyRootFilesystem: true` and
# zero in-cluster `apk add` / `curl` calls.

ARG SMOKE_SOURCE=runtime

FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS builder

SHELL ["/bin/bash", "-o", "pipefail", "-c"]

# apt-snapshot.sh pins every package to one dated archive.
# hadolint ignore=DL3008
RUN --mount=type=bind,from=apt-snapshot,source=apt-snapshot.sh,target=/tmp/apt-snapshot.sh \
    bash /tmp/apt-snapshot.sh \
    && apt-get update -qq \
    && apt-get install -y -qq --no-install-recommends \
      ca-certificates \
      curl \
      gzip \
      jq \
      patch \
      python3 \
      tar \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /build
COPY components.json /build/components.json
COPY --chmod=0755 build.sh /build/build.sh

RUN --mount=type=bind,from=ha-patches,target=/patches,readonly \
    /build/build.sh /build/components.json /patches /components

FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS runtime

COPY --from=builder --chown=1000:1000 /components /components
COPY --chmod=0755 sync-components.sh /usr/local/bin/sync-components.sh

LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"

USER 1000:1000
ENTRYPOINT ["/usr/local/bin/sync-components.sh"]

FROM ${SMOKE_SOURCE} AS smoke
SHELL ["/bin/bash", "-o", "pipefail", "-c"]
RUN /usr/local/bin/sync-components.sh /tmp/smoke-config \
    && test -f /tmp/smoke-config/custom_components/adaptive_lighting/.installed_version \
    && test -f /tmp/smoke-config/custom_components/audiconnect/.installed_version \
    && test -f /tmp/smoke-config/custom_components/dreo/.installed_version \
    && test -f /tmp/smoke-config/custom_components/emporia_vue/.installed_version \
    && test -f /tmp/smoke-config/custom_components/eufy_security/.installed_version \
    && test -f /tmp/smoke-config/custom_components/kumo/.installed_version \
    && test -f /tmp/smoke-config/custom_components/mysa/.installed_version \
    && test -f /tmp/smoke-config/custom_components/petlibro/.installed_version \
    && test -f /tmp/smoke-config/custom_components/sonoff/.installed_version \
    && test -f /tmp/smoke-config/www/community/custom-brand-icons/custom-brand-icons.js \
    && test -f /tmp/smoke-config/www/community/custom-brand-icons/custom-brand-icons.js.gz \
    && test -f /tmp/smoke-config/www/community/custom-brand-icons/.installed_version \
    && rm -rf /tmp/smoke-config

FROM runtime AS image
