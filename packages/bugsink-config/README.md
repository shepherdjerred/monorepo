# First-party Errors and OpenTelemetry configuration

`@shepherdjerred/bugsink-config` owns the shared first-party Errors data
collection policy (Sentry envelope SDK) and the shared Bun OpenTelemetry
tracing bootstrap for applications across the monorepo. Its root export is pure
and browser-safe.

## Errors SDK policy

Use the canonical `errors*` exports (legacy `bugsink*` aliases remain exported
for backward compatibility):

```ts
import {
  errorsBrowserOptions,
  errorsDataCollection,
} from "@shepherdjerred/bugsink-config";

Sentry.init({
  ...errorsBrowserOptions({ dsn, environment, release }),
});
```

Both option factories set `attachStacktrace: false` (preventing `captureMessage`
from turning into synthetic stack-frame exceptions) and retain the strict
privacy policy: no automatic user information, cookies, HTTP bodies, GenAI
input/output, database query data, queue data, or GraphQL documents/variables.
Header and query filters retain safe context while stripping forwarding, IP,
remote, and user fields.

Applications pass `ERRORS_DSN` (with `resolveErrorsDsn` falling back to legacy
`BUGSINK_DSN`), `release`, and `environment` explicitly from their own bootstrap
configuration. The new name wins when the two differ, and a blank value counts as
unset. Hub resolves its second, Temporal-project DSN with
`resolveTemporalErrorsDsn` (`TEMPORAL_ERRORS_DSN`, then `TEMPORAL_BUGSINK_DSN`);
the two pairs never substitute for each other. `errorsServerOptions` from `@shepherdjerred/bugsink-config/server`
rejects any ambient `SENTRY_*` environment variables and keeps SDK tracing off:

```ts
import {
  errorsServerOptions,
  initServerErrorReporting,
  resolveErrorsDsn,
} from "@shepherdjerred/bugsink-config/server";

initServerErrorReporting({
  ERRORS_DSN: resolveErrorsDsn(Bun.env),
  ENVIRONMENT: "production",
  VERSION: Bun.env["VERSION"],
});
```

## OpenTelemetry server tracing (`./otel`)

`@shepherdjerred/bugsink-config/otel` provides `initServerTracing` and
`resolveOtlpEndpoint` targeting the in-cluster `alloy-gateway` collector
(`http://alloy-gateway.alloy-gateway.svc.cluster.local:4318`):

```ts
import { initServerTracing } from "@shepherdjerred/bugsink-config/otel";

const tracing = initServerTracing({ serviceName: "my-service" });
// On shutdown:
await tracing.shutdown();
```

It exports traces in the background. One export may take two seconds
(`TRACE_EXPORT_TIMEOUT_MS`), retries included; `shutdown` waits no longer than
that for the last one, and logs `trace_flush_failed` instead of rejecting.

Services built on `@shepherdjerred/console-server` initialize this `NodeSDK`
automatically whenever `OTEL_EXPORTER_OTLP_ENDPOINT` is set.

## Verification

```bash
bun run build
bun run typecheck
bun run test
bun run lint
```
