# Preserve OpenEBS 2.11.2 and its runtime utilities.
ARG SMOKE_SOURCE=image
FROM golang:1.27.5@sha256:3e9fdd830830e9c6005d172aefd8a14aa1fd193c9975c6cb244b7810173f6d1a AS builder
WORKDIR /src
RUN git init . && git remote add origin https://github.com/openebs/zfs-localpv.git \
  && git fetch --depth 1 origin 24bbd8942d5fba8897e83a2c69b532c0215157da \
  && git checkout --detach FETCH_HEAD
COPY netcat-timeout.patch /tmp/netcat-timeout.patch
COPY compressed-send.patch /tmp/compressed-send.patch
COPY netcat_timeout_test.go pkg/zfs/
RUN git apply /tmp/netcat-timeout.patch /tmp/compressed-send.patch
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
  go test ./pkg/zfs \
  && CGO_ENABLED=0 go build -mod=readonly \
  -ldflags "-X github.com/openebs/zfs-localpv/v2/pkg/version.GitCommit=24bbd8942d5fba8897e83a2c69b532c0215157da -X github.com/openebs/zfs-localpv/v2/pkg/version.Version=2.11.2 -X github.com/openebs/zfs-localpv/v2/pkg/version.VersionMeta=netcat-idle-300s-compressed-send" \
  -o /out/zfs-driver ./cmd

FROM openebs/zfs-driver:2.11.2@sha256:0234692bb4a48b3e70d0bc25f3327ca2b6f1c93d57a066eea755a5c0d94bfb2d AS image
COPY --from=builder /out/zfs-driver /usr/local/bin/zfs-driver
LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"

FROM ${SMOKE_SOURCE} AS smoke
RUN ["/usr/local/bin/zfs-driver", "--help"]
