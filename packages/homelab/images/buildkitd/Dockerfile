# Preserve upstream BuildKit v0.35.2 and its bundled runtime; change only how
# the image exporter's rewrite-timestamp converter reuses rewritten layers.
# moby/buildkit v0.35.2 is commit 44bd8481ac316b532d5514834d7796cfcd1f4ec6.
# The release tag, this commit, the version string and the FROM digest below
# move together (buildkitd.test.ts checks them against the version catalog).
ARG SMOKE_SOURCE=image
FROM golang:1.27.5@sha256:3e9fdd830830e9c6005d172aefd8a14aa1fd193c9975c6cb244b7810173f6d1a AS builder
WORKDIR /src
RUN git init . && git remote add origin https://github.com/moby/buildkit.git \
  && git fetch --depth 1 origin 44bd8481ac316b532d5514834d7796cfcd1f4ec6 \
  && git checkout --detach FETCH_HEAD
COPY rewrite-timestamp-reuse.patch /tmp/rewrite-timestamp-reuse.patch
RUN git apply /tmp/rewrite-timestamp-reuse.patch
# Upstream's static buildkitd build (Dockerfile `buildkitd` stage at
# v0.35.2): CGO off, vendored modules, the same tags. Build metadata marks the
# patch without changing semver precedence for clients that gate on version.
RUN --mount=type=cache,target=/root/.cache/go-build \
  go test -mod=vendor ./util/converter/ ./util/compression/ \
  && go test -mod=vendor ./cache/ -run 'TestDiskUsageCountsRetainedRewrittenBlobs' \
  && CGO_ENABLED=0 go build -mod=vendor \
  -ldflags "-X github.com/moby/buildkit/version.Version=v0.35.2+rewrite-reuse.1 -X github.com/moby/buildkit/version.Revision=44bd8481ac316b532d5514834d7796cfcd1f4ec6 -X github.com/moby/buildkit/version.Package=github.com/moby/buildkit -extldflags '-static'" \
  -tags "osusergo netgo static_build seccomp grpcnotrace" \
  -o /out/buildkitd ./cmd/buildkitd

FROM moby/buildkit:v0.35.2@sha256:806a47f64ca083ba5729962932a9a5221cce2caf09948e20e671161835091f0c AS image
COPY --from=builder /out/buildkitd /usr/bin/buildkitd
LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"

FROM ${SMOKE_SOURCE} AS smoke
RUN ["/usr/bin/buildkitd", "--version"]
