# The upstream 3.6.0 plugin with GUID-based restore, rotation, expiry sweep
# and age encryption of streams and backup metadata.
ARG SMOKE_SOURCE=image
FROM golang:1.27.5@sha256:3e9fdd830830e9c6005d172aefd8a14aa1fd193c9975c6cb244b7810173f6d1a AS builder
WORKDIR /src
RUN git init . && git remote add origin https://github.com/openebs/velero-plugin.git \
  && git fetch --depth 1 origin cea57783e3ed887d2b7b0e7bafc436ff26bd9a7b \
  && git checkout --detach FETCH_HEAD
COPY chain.patch /tmp/chain.patch
COPY shared.patch /tmp/shared.patch
COPY zfs_chain.go zfs_chain_test.go zfs_gc.go zfs_gc_test.go pkg/clouduploader/
COPY zfs_shared.go zfs_shared_test.go pkg/clouduploader/
COPY zfs_expiry.go zfs_expiry_test.go pkg/clouduploader/
COPY plugin_gc.go plugin_gc_test.go pkg/zfs/plugin/
COPY plugin_lease.go plugin_lease_test.go pkg/zfs/plugin/
COPY plugin_shared.go plugin_shared_test.go pkg/zfs/plugin/
COPY velero_backups.go pkg/velero/backups.go
RUN git apply --unidiff-zero /tmp/chain.patch
COPY stream.patch /tmp/stream.patch
COPY restore.patch /tmp/restore.patch
COPY encryption.patch /tmp/encryption.patch
COPY stream.go stream_test.go restore_reader.go restore_reader_test.go pkg/clouduploader/
COPY age_stream.go age_stream_test.go object_store.go object_store_test.go pkg/clouduploader/
COPY transfer_result.go transfer_result_test.go pkg/zfs/plugin/
COPY report_stream.go report_stream_test.go pkg/zfs/plugin/
# `errors-go` is a BuildKit named context supplied by Bake.
# hadolint ignore=DL3022
COPY --from=errors-go . /errors-go
COPY error_reporting.go error_reporting_test.go pkg/errorreporting/
RUN go mod edit -require=github.com/shepherdjerred/monorepo/packages/errors-go@v0.0.0 \
  -replace=github.com/shepherdjerred/monorepo/packages/errors-go=/errors-go
COPY report_object.go pkg/clouduploader/
COPY report_snapshot.go report_snapshot_test.go velero-blockstore-openebs/
RUN sed -i 's/return \&zfssnap.BlockStore{Log: logger}, nil/return \&reportedSnapshotter{\&zfssnap.BlockStore{Log: logger}}, nil/' velero-blockstore-openebs/main.go
RUN sed -i '/^import (/a\	er "github.com/openebs/velero-plugin/pkg/errorreporting"' velero-blockstore-openebs/main.go \
  && sed -i '/^func main() {/a\	defer er.Flush()' velero-blockstore-openebs/main.go \
  && sed -i '/defer er.Flush()/a\	defer er.RecoverPanic("process.panic")' velero-blockstore-openebs/main.go \
  && grep -q 'defer er.Flush()' velero-blockstore-openebs/main.go \
  && grep -q 'defer er.RecoverPanic("process.panic")' velero-blockstore-openebs/main.go
RUN git apply /tmp/stream.patch && git apply --unidiff-zero /tmp/restore.patch \
  && git apply --unidiff-zero /tmp/encryption.patch \
  && git apply --unidiff-zero /tmp/shared.patch
RUN sed -i '/func (p \*Plugin) doUpload(/a\	defer reportStreamPanic()' pkg/zfs/plugin/backup.go \
  && sed -i '/func (p \*Plugin) doDownload(/a\	defer reportStreamPanic()' pkg/zfs/plugin/restore.go \
  && grep -q 'defer reportStreamPanic()' pkg/zfs/plugin/backup.go \
  && grep -q 'defer reportStreamPanic()' pkg/zfs/plugin/restore.go \
  && grep -q 'reportedSnapshotter{&zfssnap.BlockStore{Log: logger}}' velero-blockstore-openebs/main.go
# Client-side encryption of streams and backup metadata (age v1.3.2).
RUN --mount=type=cache,target=/go/pkg/mod go get filippo.io/age@v1.3.2 golang.org/x/term@v0.45.0
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
  go test ./pkg/clouduploader ./pkg/zfs/plugin ./pkg/errorreporting ./velero-blockstore-openebs \
  && CGO_ENABLED=0 go build -o /out/velero-blockstore-openebs ./velero-blockstore-openebs
COPY copy-plugin.go /tmp/copy-plugin.go
RUN CGO_ENABLED=0 go build -o /out/copy-plugin /tmp/copy-plugin.go
FROM scratch AS image
COPY --from=builder /out/ /
# Velero's plugins EmptyDir uses fsGroup 65532 so this init can write as non-root.
USER 65532:65532
ENTRYPOINT ["/copy-plugin"]
LABEL org.opencontainers.image.source="https://github.com/shepherdjerred/monorepo"

# Inspect the scratch image from a shell-capable harness.
FROM ${SMOKE_SOURCE} AS smoke-source
FROM builder AS smoke
COPY --from=smoke-source /velero-blockstore-openebs /candidate/velero-blockstore-openebs
COPY --from=smoke-source /copy-plugin /candidate/copy-plugin
RUN test -x /candidate/velero-blockstore-openebs && test -x /candidate/copy-plugin
