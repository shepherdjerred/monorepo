# syntax=docker/dockerfile:1-labs@sha256:36366b12c1dffb228bb25e9feffb73707b93388f084f4927d2b7686dba29e76a
# Pre-baked runtime image for the privileged host textfile collectors
# (nvme-metrics, smartctl, zfs-snapshots, zfs-zpool).
#
# Shipping nvme-cli, smartmontools, zfsutils-linux, bash, gawk, python3, and
# python3-prometheus-client inside this image eliminates all in-cluster
# `apk add` / `pip install` calls at pod startup, lets every collector run with
# `readOnlyRootFilesystem: true`, and removes external HTTPS egress from the
# host-collector NetworkPolicy.

ARG SMOKE_SOURCE=runtime

FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS runtime

SHELL ["/bin/bash", "-o", "pipefail", "-c"]

# Enable Debian `contrib` for `zfsutils-linux` while pinning every package to
# the repository's dated snapshot archive via apt-snapshot.sh.
# hadolint ignore=DL3008
RUN --mount=type=bind,from=apt-snapshot,source=apt-snapshot.sh,target=/tmp/apt-snapshot.sh \
    sed -i 's/^Components: main$/Components: main contrib/' /etc/apt/sources.list.d/debian.sources \
    && bash /tmp/apt-snapshot.sh \
    && apt-get update -qq \
    && apt-get install -y -qq --no-install-recommends \
      bash \
      gawk \
      nvme-cli \
      python3 \
      python3-prometheus-client \
      smartmontools \
      zfsutils-linux \
    && rm -rf /var/lib/apt/lists/* /var/log/apt/* /var/log/dpkg.log /var/log/alternatives.log /var/cache/ldconfig/aux-cache

ENV PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"

# Default the image to a non-root UID (hadolint DL3002); the host-collector
# DaemonSets explicitly set securityContext.runAsUser/runAsGroup to 0 at runtime
# so they can read /dev/nvme*, raw SMART block devices, and /dev/zfs ioctls.
USER 1000:1000

FROM ${SMOKE_SOURCE} AS smoke
SHELL ["/bin/bash", "-o", "pipefail", "-c"]
RUN nvme version \
    && smartctl -V \
    && test -x /usr/sbin/zfs \
    && test -x /usr/sbin/zpool \
    && bash --version \
    && gawk --version \
    && python3 -c "import prometheus_client; print(prometheus_client.__file__)"

FROM runtime AS image
