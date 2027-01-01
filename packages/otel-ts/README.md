# @shepherdjerred/otel-ts

Shared OpenTelemetry `NodeSDK` trace bootstrap for first-party TypeScript
services running on Bun.

## Usage

```ts
import { initOtelTracing } from "@shepherdjerred/otel-ts";

const tracing = initOtelTracing({
  serviceName: "finance",
  endpoint: config.OTEL_EXPORTER_OTLP_ENDPOINT,
});

// On process shutdown:
await tracing.shutdown();
```

## API

- `initOtelTracing(options)`: Starts a `NodeSDK` configured with
  `OTLPTraceExporter`, `BatchSpanProcessor`, `AsyncLocalStorageContextManager`,
  and `service.name` plus any `resourceAttributes`. Returns a disabled no-op
  handle when `enabled` is `false`, `env.TELEMETRY_ENABLED === "false"`, or no
  OTLP endpoint is configured. `handle.shutdown()` is idempotent.
- `normalizeOtlpTraceUrl(endpoint)`: Trims whitespace and trailing slashes and
  appends `/v1/traces` (preserving URLs that already end in `/v1/traces`).
- `resolveOtlpEndpoint(env)`: Resolves `OTEL_EXPORTER_OTLP_ENDPOINT` (with
  legacy `OTLP_ENDPOINT` fallback) from an environment record.
