# `@shepherdjerred/llm-gateway`

Rust LLM reverse proxy (`:7480`) and TLS-terminating CONNECT forward proxy (`:8080`) with model catalog validation, policy enforcement, OTLP telemetry, Prometheus metrics, and S3/SeaweedFS body archival.

## Endpoints & Ports

- **`:7480` (HTTP API / Reverse Proxy)**: Provider reverse proxy (`reverse_proxy`), admin API (`admin`), public CA certificate (`GET /ca.pem`), and Prometheus metrics (`metrics`).
- **`:8080` (CONNECT Forward Proxy)**: TLS-terminating HTTP CONNECT proxy (`connect`) using gateway CA certificates (`tls`) for client-side tool traffic.

### Realtime WebSocket

`GET /openai/v1/realtime?model=<id>` (WebSocket upgrade) bridges to OpenAI
Realtime. `?model=` is required; a session without it is rejected with
`400`. When the session closes the gateway records one spend event, summing
`response.done` usage across the session — including
`input_token_details.audio_tokens`, `input_token_details.cached_tokens_details.audio_tokens`
and `output_token_details.audio_tokens` — priced with the model's
`audioInput` / `cachedAudioInput` / `audioOutput` catalog rates. Audio tokens
are a subset of the input/output totals, so the text rates apply to the
remainder. Image input tokens are priced at the text input rate.

## Admin API

All `/admin/v1/*` routes require `Authorization: Bearer $ADMIN_TOKEN`.

### `GET /admin/v1/spend/daily?since=&until=`

Rolls `spend_events` up by UTC day, provider and billing mode over
`[since, until)` (RFC 3339; defaults to the 30 days before now). Hub's
`/llm/spend` chart reads it through `/api/llm/spend/daily`.

```json
[
  {
    "day": "2026-12-17",
    "provider": "openai",
    "billing_mode": "api",
    "cost_usd": 0.0124,
    "input_tokens": 125000,
    "output_tokens": 8300,
    "request_count": 2
  }
]
```

### `POST /admin/v1/traces/import`

Imports legacy client-side `llm-archive` index rows so the trace list and the
daily rollup cover history from before the gateway. Each row is upserted into
`trace_archive_index` keyed on `(trace_id, span_id)`, and a newly inserted row
also gets a `spend_events` row dated at its `capturedAtMs` (with a stable
per-span id), so re-running an import never double-counts. At most 500 rows per
request. Nothing is written unless every row is valid: a row that fails
validation rejects the batch with `400` naming `rows[i]`, while malformed JSON
or a missing or mistyped field is rejected by the JSON extractor (`400` or
`422`) without a row index.

Each row is an `ArchivedSpanIndexRow` from
`@shepherdjerred/llm-observability/llm-traces` (what Temporal's
`parseArchiveEnvelopeToIndexRow` produces) plus the object's `sha256`.
Unlisted fields (`callSite`, `responseId`, `finishReason`, `hasToolIo`) are
accepted and ignored.

| Field                                    | Maps to                                                         |
| ---------------------------------------- | --------------------------------------------------------------- |
| `archiveBucket` (request level)          | `archive_bucket`                                                |
| `s3Key`                                  | `archive_key` (relative key; no leading `/` or `..`)            |
| `traceId`, `spanId`                      | `trace_id`, `span_id`                                           |
| `capturedAtMs`                           | `started_at` and the spend event's `created_at`                 |
| `service`                                | `caller`                                                        |
| `provider`                               | `provider` (gateway provider names and aliases)                 |
| `responseModel` ?? `requestModel`        | `model` (`unknown` when both are null)                          |
| `inputTokens`, `outputTokens`            | token columns                                                   |
| `cacheReadTokens`, `cacheCreationTokens` | spend usage: Anthropic cache reads; OpenAI/Gemini cached input  |
| `bytesCompressed`, `bytesUncompressed`   | `compressed_bytes`, `uncompressed_bytes`                        |
| `sha256`                                 | `sha256` of the gzipped object (64 hex chars, required)         |
| `billingMode` (optional)                 | `billing_mode`; defaults to `api`                               |
| `costUsd` (optional)                     | `cost_usd`; otherwise priced from the catalog at `capturedAtMs` |

`host` is `unknown`, `status_code` is `200`, and parent span, session and
subject are null: the legacy envelope does not record them.

```json
{
  "archiveBucket": "llm-archive",
  "rows": [
    {
      "s3Key": "llm/temporal/openai/2026/12/01/0af7…319c-b7ad…3331.json.gz",
      "traceId": "0af7651916cd43dd8448eb211c80319c",
      "spanId": "b7ad6b7169203331",
      "capturedAtMs": 1796126400000,
      "service": "temporal",
      "provider": "openai",
      "requestModel": "gpt-6-luna",
      "responseModel": "gpt-6-luna",
      "inputTokens": 120000,
      "outputTokens": 8000,
      "cacheReadTokens": 40000,
      "cacheCreationTokens": 0,
      "bytesCompressed": 900,
      "bytesUncompressed": 4000,
      "sha256": "cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd"
    }
  ]
}
```

Response:

```json
{
  "received": 1,
  "inserted_traces": 1,
  "updated_traces": 0,
  "inserted_spend_events": 1,
  "unpriced_rows": 0
}
```

`unpriced_rows` counts rows without `costUsd` whose model the catalog cannot
price; they are recorded at `$0`.

## Configuration

Configured via environment variables (`src/config.rs`):

| Variable                      | Default                         | Purpose                                              |
| ----------------------------- | ------------------------------- | ---------------------------------------------------- |
| `HOST`                        | `0.0.0.0`                       | Reverse proxy / API bind address                     |
| `PORT`                        | `7480`                          | Reverse proxy / API listen port                      |
| `PROXY_HOST`                  | `0.0.0.0`                       | CONNECT proxy bind address                           |
| `PROXY_PORT`                  | `8080`                          | CONNECT proxy listen port                            |
| `CATALOG_PATH`                | `/etc/llm-gateway/catalog.json` | Path to `llm-models` catalog JSON                    |
| `DATABASE_URL`                | —                               | PostgreSQL connection string for gateway persistence |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | —                               | OTLP/HTTP collector endpoint (`alloy-gateway:4318`)  |
| `OTEL_SERVICE_NAME`           | `llm-gateway`                   | OpenTelemetry service name                           |
| `SEAWEEDFS_ENDPOINT`          | —                               | SeaweedFS S3 endpoint (`seaweedfs-s3:8333`)          |
| `SEAWEEDFS_BUCKET`            | `llm-archive`                   | Bucket name for archived request/response payloads   |

## Development

```bash
bun --cwd packages/llm-gateway run build
bun --cwd packages/llm-gateway run typecheck
bun --cwd packages/llm-gateway run lint
bun --cwd packages/llm-gateway run test
```
