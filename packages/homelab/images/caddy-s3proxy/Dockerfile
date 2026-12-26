# Custom Caddy with the S3 proxy plugin.
#
# A builder stage runs `xcaddy build` to compile a custom Caddy binary with the
# S3 proxy module, then the binary is copied into the runtime Caddy Alpine image.
#
# Uses the permanent in-repo fork of lindenlab/caddy-s3-proxy under `./plugin/`
# as a drop-in for the upstream module — keeps the `github.com/lindenlab/caddy-s3-proxy`
# import path so existing Caddyfiles work, while integrating native HEAD support,
# the 304-on-index fix, 206 + Accept-Ranges on byte-range requests (Safari refuses
# to play video from origins that answer 200 to Range requests), Caddy deferred
# header flushing with authoritative Content-Length preservation (needed by
# Cloudflare to serve byte ranges for large downloads), and missing-directory
# 404.html error-page handling.

# renovate: datasource=docker depName=caddy
ARG SMOKE_SOURCE=runtime
FROM caddy:2.11.9-builder-alpine@sha256:86e132d1d6db8850352b2dbc15f82a4cb25363ac305ee41e11405873e5931f37 AS builder

# xcaddy --with module for the permanent in-repo S3 proxy plugin fork.
COPY plugin/ /tmp/caddy-s3-proxy/
RUN go -C /tmp/caddy-s3-proxy test ./... \
  && xcaddy build --with github.com/lindenlab/caddy-s3-proxy=/tmp/caddy-s3-proxy

# renovate: datasource=docker depName=caddy
FROM caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0 AS runtime

COPY --from=builder /usr/bin/caddy /usr/bin/caddy

# The base image gives Caddy a file capability for privileged ports. That
# prevents exec when a hardened gateway drops all capabilities. Workloads use
# unprivileged listeners instead of relying on binary capabilities.
RUN setcap -r /usr/bin/caddy

LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"

USER 1000:1000

FROM ${SMOKE_SOURCE} AS smoke
# Alpine base: busybox ash supports pipefail, so a failing `caddy list-modules`
# fails the smoke check instead of being masked by grep.
SHELL ["/bin/ash", "-o", "pipefail", "-c"]
RUN test -z "$(getcap /usr/bin/caddy)"
USER 1000:1000
RUN caddy version && caddy list-modules | grep -F "http.handlers.s3proxy"
RUN --mount=type=secret,id=caddyfile,uid=1000,gid=1000 \
  caddy adapt --config /run/secrets/caddyfile --adapter caddyfile >/dev/null

FROM runtime AS image
