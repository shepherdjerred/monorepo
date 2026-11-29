# Custom Caddy with the S3 proxy plugin.
#
# A builder stage runs `xcaddy build` to compile a custom Caddy binary with the
# S3 proxy module, then the binary is copied into the runtime Caddy Alpine image.
#
# Uses shepherdjerred/caddy-s3-proxy as a drop-in for the upstream lindenlab
# module — keeps the import path so existing Caddyfiles work, but adds native
# HEAD support, fixes the 304-on-index regression, and returns 206 +
# Accept-Ranges on byte-range requests (Safari refuses to play video from
# origins that answer 200 to Range requests). The pinned source is patched
# locally to flush Caddy's deferred response headers and preserve the object's
# Content-Length before streaming. Cloudflare needs that length to serve ranges
# for large downloads. The build tests full and partial HTTP response framing.

# renovate: datasource=docker depName=caddy
ARG SMOKE_SOURCE=runtime
FROM caddy:2.11.9-builder-alpine@sha256:86e132d1d6db8850352b2dbc15f82a4cb25363ac305ee41e11405873e5931f37 AS builder

# xcaddy --with module for the S3 proxy plugin. The fork keeps the upstream
# import path and adds HEAD support, the 304-on-index fix, and 206/Accept-Ranges
# on byte-range responses. The source commit is pinned because the compatibility
# patch below must be applied to the exact tree it was reviewed against.
COPY caddy-s3proxy-header-flush.patch /tmp/caddy-s3proxy-header-flush.patch
COPY caddy-s3proxy-directory-404.patch /tmp/caddy-s3proxy-directory-404.patch
COPY get_object_test.go /tmp/get_object_test.go
RUN git init /tmp/caddy-s3-proxy \
  && git -C /tmp/caddy-s3-proxy remote add origin https://github.com/shepherdjerred/caddy-s3-proxy.git \
  && git -C /tmp/caddy-s3-proxy fetch --depth 1 origin 2333a6ed263df951a2a017ef248af8c97fbf8b42 \
  && git -C /tmp/caddy-s3-proxy checkout --detach FETCH_HEAD \
  && git -C /tmp/caddy-s3-proxy apply --unidiff-zero /tmp/caddy-s3proxy-header-flush.patch \
  && git -C /tmp/caddy-s3-proxy apply /tmp/caddy-s3proxy-directory-404.patch \
  && cp /tmp/get_object_test.go /tmp/caddy-s3-proxy/archive_get_object_test.go \
  && go -C /tmp/caddy-s3-proxy test -run '^Test(ArchiveResponseLength|ConditionalResponse|MissingDirectoryServes404Page)$' ./... \
  && xcaddy build --with github.com/lindenlab/caddy-s3-proxy=/tmp/caddy-s3-proxy

# renovate: datasource=docker depName=caddy
FROM caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0 AS runtime

COPY --from=builder /usr/bin/caddy /usr/bin/caddy

# The base image gives Caddy a file capability for privileged ports. That
# prevents exec when a hardened gateway drops all capabilities. Workloads use
# unprivileged listeners instead of relying on binary capabilities.
RUN setcap -r /usr/bin/caddy

LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"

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
