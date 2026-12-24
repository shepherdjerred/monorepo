# `@shepherdjerred/charts`

First-party Rust Helm chart repository and read-only `@shepherdjerred/console-ui`
catalog console, replacing ChartMuseum on a single SQLite WAL + blob PVC.

## HTTP API

| Method | Path                         | Description                                                                    |
| ------ | ---------------------------- | ------------------------------------------------------------------------------ |
| `GET`  | `/healthz`                   | Liveness probe (`200 "ok"`).                                                   |
| `GET`  | `/readyz`                    | Readiness probe checking SQLite `SELECT 1` and staging-dir writeability.       |
| `GET`  | `/metrics`                   | Prometheus metrics exposition (`charts_*`).                                    |
| `GET`  | `/index.yaml`                | Helm v1 repository index cached by `catalog_revision` with strong `ETag`.      |
| `GET`  | `/charts/:filename`          | Immutable `.tgz` archive stream (`Cache-Control: public, max-age=31536000`).   |
| `GET`  | `/api/charts`                | All charts grouped newest-first (`Record<string, ChartReleaseView[]>`).        |
| `GET`  | `/api/charts/:name`          | Releases for `:name` newest-first, or `404` when absent.                       |
| `GET`  | `/api/charts/:name/:version` | Metadata for a single `(name, version)`, or `404` when absent.                 |
| `GET`  | `/api/summary`               | Single-load catalog summary and release inventory for the console SPA.         |
| `POST` | `/api/charts`                | Basic Auth upload (`201`, `200` idempotent, `409` conflict, `507` over quota). |

## Configuration

| Variable                      | Default                    | Purpose                                                             |
| ----------------------------- | -------------------------- | ------------------------------------------------------------------- |
| `HOST`                        | `0.0.0.0`                  | Listen address.                                                     |
| `PORT`                        | `7370`                     | Listen port.                                                        |
| `CHARTS_DATA_DIR`             | `/var/lib/charts`          | Root directory holding `charts.sqlite3`, `blobs/`, `staging/`.      |
| `CHARTS_STATIC_DIR`           | `/usr/share/charts/client` | Built Vite SPA directory (falls back to `dist/client`).             |
| `CHARTS_QUOTA_BYTES`          | `8053063680`               | Limit on stored archive bytes. See [Storage quota](#storage-quota). |
| `CHARTS_BASIC_AUTH_USER`      | unset                      | Username required for `POST /api/charts`.                           |
| `CHARTS_BASIC_AUTH_PASS`      | unset                      | Password required for `POST /api/charts`.                           |
| `CHARTS_BASIC_AUTH_PASS_FILE` | unset                      | File containing password for `POST /api/charts`.                    |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | unset                      | OTLP collector for request traces. Tracing is off without it.       |

The shared Flags bootstrap variables (`FEATURE_FLAGS_MODE=flags`, `FLAGS_URL`,
`FLAGS_DEPLOYMENT`) select the flag deployment that decides quota enforcement.
Without them the quota is only reported.

## Storage quota

`charts_storage_bytes` over `charts_quota_bytes` drives the console meter and
the `ChartsStorageQuotaHigh` (75%) and `ChartsStorageQuotaCritical` (90%)
alerts. A new release that would pass the quota is handled by the boolean flag
`charts-quota-enforcement-enabled` in `charts/prod`:

| Flag                 | Upload                                                                    | `charts_over_quota_uploads_total` |
| -------------------- | ------------------------------------------------------------------------- | --------------------------------- |
| on                   | Refused with `507` and `code: "quota_exceeded"`; no file or row is stored | `rejected`                        |
| off                  | Stored                                                                    | `accepted_enforcement_off`        |
| unreadable within 2s | Stored                                                                    | `accepted_flag_unavailable`       |

- An upload reads the flag only when it would pass the quota, and each one reads
  it again, so turning it off accepts uploads at once without a deployment.
- Each server also reads the flag every minute, logs when the result changes and
  exports three gauges, which stay 0 without a configured flag deployment:
  - `charts_quota_flag_readable`: whether the last read succeeded.
  - `charts_quota_enforcement_enabled`: whether over-quota uploads are refused.
    It is 0 while the flag cannot be read, because they are then stored; read it
    together with `charts_quota_flag_readable`.
  - `charts_quota_flag_last_read_timestamp_seconds`: the last successful read.
- `ChartsQuotaFlagUnreadable` fires after 30 minutes in which reads fail, or the
  last read is over 5 minutes old or not exported.
  `ChartsOverQuotaUploadUnchecked` fires when an upload was stored as
  `accepted_flag_unavailable`.
- After a refusal, turn the flag off and rerun the newest `main` pipeline. An
  older one is refused as stale once a newer build has published any chart.
- The check counts received bytes, not `Content-Length`, under the upload lock.
  Concurrent uploads, and two pods during a rollout, cannot pass it together.
- Uploading a stored version again adds nothing and is never refused for quota.
- A refusal is recorded as an error span, because it blocks a deployment.
- Charts never deletes, hides or evicts a release; Delivery rolls back to old
  ones. Free space by raising the quota and the `charts-data` volume together,
  and keep the quota below the volume's usable size. The default is the deployed
  7.5 GiB, on an 8 GiB claim with 8,547,074,048 usable bytes.

## Rollouts and shared data directories

The Deployment rolls with `maxSurge: 1` and `maxUnavailable: 0`, so the old pod
serves until the new one is Ready. Both pods mount the same claim on one node,
so the server tolerates another process on its data directory:

- Every mutation holds an exclusive `flock` on `charts.lock`: an upload from its
  first lookup through its SQLite commit, and startup's staging cleanup, schema
  setup and blob reconciliation. Startup therefore waits for an in-flight
  upload and never removes its staging file. The kernel drops the lock when its
  holder exits.
- The readiness probe writes a uniquely named file without the lock, and
  tolerates another server's startup removing it.
- Reads that pair `catalog_revision` with rows run in one SQLite read
  transaction. The `index.yaml` cache compares the revision in SQLite on every
  request, so it sees uploads from either process.

## Verification

```bash
mise exec rust sccache -- cargo fmt --manifest-path packages/charts/Cargo.toml --all -- --check
mise exec rust sccache -- cargo clippy --manifest-path packages/charts/Cargo.toml --workspace --all-targets --locked -- -D warnings
mise exec rust sccache -- cargo test --manifest-path packages/charts/Cargo.toml --workspace --locked
bunx turbo run build typecheck test lint --filter=@shepherdjerred/charts
docker build --target smoke -f packages/charts/Dockerfile .
```
