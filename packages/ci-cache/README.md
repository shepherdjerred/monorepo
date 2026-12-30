# `@shepherdjerred/ci-cache`

Unified Rust streaming build-cache server (`:7380`) and read-only
`@shepherdjerred/console-ui` inspector console serving:

- **Turborepo Remote Cache v8 (`/v8/*`)**: Bearer `TURBO_TOKEN`, streaming
  uploads up to `512 MiB`, verbatim `x-artifact-tag` replay so main vs. PR
  signature verification stays strictly client-side, `/v8/artifacts/events`, and
  `/v8/clean`.
- **Gradle `HttpBuildCache` (`/cache/{*key}`)**: HTTP Basic Auth (`ci-main`
  read-write up to `100 MiB`; `ci-pull-request` read-only with `403 Forbidden`
  on writes).
- **`mozilla/sccache` WebDAV (`/sccache/{*path}`)**: HTTP Basic Auth with
  `MKCOL` acknowledgment and copy-on-write PR overlay (`ci-main` reads/writes
  `sccache:trusted`; `ci-pull-request` reads `sccache:pr` with fallback to
  `sccache:trusted` and writes exclusively to `sccache:pr`).

## Storage & Eviction

Artifacts stream in `64 KiB` chunks into `<CI_CACHE_DATA_DIR>/staging/<uuid>.part`
with on-the-fly SHA-256 hashing (`sync_data()` + atomic `rename()` into sharded
`blobs/<namespace>/<prefix2>/<sha256_key>`). Metadata lives in SQLite WAL
(`index.sqlite3`), while `GET`/`HEAD` cache hits buffer `last_accessed_at` and
`hit_count` deltas in memory and flush in a single batched transaction every
30 seconds.

Continuous eviction enforces per-namespace TTLs (`14d` for `turbo:*` and
`sccache:pr`; `30d` for `gradle:main` and `sccache:trusted`) and byte watermarks
(`850 GiB` high watermark -> `780 GiB` low watermark against a `1 TiB` quota).

## Admin Namespace Purge

`POST /api/admin/purge` (authenticated with Bearer `TURBO_TOKEN`) purges a
single cache namespace in bounded batches (`batchSize` defaults to `500`, capped
at `2000`) so large namespaces never stall cache serving:

- **Explicit namespace required:** `namespace` must be a single non-empty,
  non-wildcard namespace (e.g. `turbo:monorepo`, `gradle:main`,
  `sccache:pr`). Wildcards (`*`, `?`), `all`, and path traversal segments are
  rejected with `400 Bad Request`.
- **Dry-run by default:** `dryRun` defaults to `true`. Dry runs delete zero
  blobs and return `matchedEntries`, `matchedBytes`, `hasMore`, and up to `20`
  `sampleKeys`.
- **Explicit confirmation:** Setting `"dryRun": false` requires
  `"confirmNamespace"` matching `"namespace"`; requests without matching
  confirmation are rejected with `400 Bad Request` and delete zero blobs.

```bash
# 1. Dry-run first (dryRun defaults to true)
curl -fsS -X POST https://ci-cache.tailnet-1a49.ts.net/api/admin/purge \
  -H "Authorization: Bearer $TURBO_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"namespace":"turbo:monorepo-pull-request"}'

# 2. Execute bounded batch purge; repeat while hasMore is true
curl -fsS -X POST https://ci-cache.tailnet-1a49.ts.net/api/admin/purge \
  -H "Authorization: Bearer $TURBO_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"namespace":"turbo:monorepo-pull-request","dryRun":false,"confirmNamespace":"turbo:monorepo-pull-request","batchSize":500}'
```

## Console releases

The server puts the image's `VERSION` in the `ci-cache-release` meta tag
when serving the console HTML. The first client import reads it for browser
errors and stale page recovery. Keeping the version out of the Vite bundle
lets CI recognize an identical rebuild and avoids restarting the
single-writer cache just to change a build number.

## Tracing

Requests are traced through [`otel-rust`](../otel-rust/README.md) when
`OTEL_EXPORTER_OTLP_ENDPOINT` is set: 10% of them, plus every `5xx` response. A
caller's `traceparent` overrides the rate.
