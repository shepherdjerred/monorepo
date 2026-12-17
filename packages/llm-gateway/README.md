# `@shepherdjerred/llm-gateway`

Rust LLM reverse proxy (`:7480`) and TLS-terminating CONNECT forward proxy (`:8080`) with model catalog validation, policy enforcement, OTLP telemetry, Prometheus metrics, and S3/SeaweedFS body archival.

## Endpoints & Ports

- **`:7480` (HTTP API / Reverse Proxy)**: Provider reverse proxy (`reverse_proxy`), admin API (`admin`), public CA certificate (`GET /ca.pem`), and Prometheus metrics (`metrics`).
- **`:8080` (CONNECT Forward Proxy)**: TLS-terminating HTTP CONNECT proxy (`connect`) using gateway CA certificates (`tls`) for client-side tool traffic.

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
