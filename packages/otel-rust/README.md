# otel-rust

Request tracing for first-party Rust services on axum. `charts` and `ci-cache`
use it. It posts OTLP/HTTP JSON to the collector, the format `llm-gateway`
sends, without the OpenTelemetry crates.

```rust
let tracer = HttpTracer::from_env("charts", Sampler::ALL);
let app = tracer.instrument(router);
// ... serve until shutdown, then:
tracer.shutdown().await;
```

- **Configuration:** `OTEL_EXPORTER_OTLP_ENDPOINT` (tracing is off without it)
  and `OTEL_SERVICE_NAME`. `otelEnv()` in the homelab package sets both.
- **Contents:** one server span per request, with its method, route template
  and status. A path, query, header or address is never recorded. `/healthz`,
  `/readyz` and `/metrics` are not traced.
- **Sampling:** the caller's `traceparent` decides. Without one, the service's
  `Sampler` does, and `5xx` responses are always kept.
- **Collector trouble:** spans go through a bounded queue to a separate thread.
  A full queue or a failed export drops spans. A request never waits, and
  shutdown waits at most one second. Lost spans are logged at most once a
  minute and counted by `charts_dropped_spans_total` and
  `ci_cache_dropped_spans_total`.
- **Downloads:** a span ends when the response headers are ready. A streamed
  download that fails partway is still recorded as `200`.

The `testing` feature has local collectors and a service runner for tests.
