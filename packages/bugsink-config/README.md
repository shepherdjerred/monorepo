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

Both option factories set `attachStacktrace: false`, which stops
`captureMessage` from inventing stack frames.

### What an event contains

Reports keep the full message, cause chain, source lines, tags and context.
`scrubErrorEvent` (`./scrub`) removes credentials: passwords, tokens, keys,
cookies, authorization headers, and secrets inside URLs. Request bodies,
headers, local variables, and every user field except the ID are never sent.
`contracts/scrub-cases.json` lists the cases that the copy in each language must
pass; add a case there when you change a rule.

Report a handled failure with the context you have:

```ts
reportServerError(error, {
  operation: "sync-feed",
  route: "/api/feeds/:id",
  requestId,
});
```

Work that runs again and again, such as a poll, a queue tick or a readiness
check, uses `reportRepeatingFailure`. It logs every failure and reports each
`operation` at most once an hour. `reportRejectedMachine` does the same for a
first-party caller whose credential was refused:

```ts
reportRepeatingFailure("feed_poll_failed", error, { operation: "feed-poll" });
reportRejectedMachine({
  operation: "refresh-auth",
  route: "/internal/refresh",
});
```

Keep operation names fixed. `createRepeatingFailureReporter` takes the clock,
interval and reporter for tests. Report each 5xx once, at the outermost place
that still has the cause; do not report a caller's mistake (4xx).

`reportServerError` adds the active OpenTelemetry trace ID, and
`errorDiagnostics` (`./diagnostics`) adds PostgreSQL, Prisma, SQLite, HTTP and
exit codes found anywhere in the cause chain. `initServerErrorReporting` also
reports uncaught exceptions and unhandled rejections, and the process still
exits with status 1. `prepareBrowserError` (`./browser`) adds the route and
drops noise from browser extensions.

A caught failure in a page needs a helper from `./browser-failures`:

- `createFailedRequestReporter()` reports a failed query or mutation once per
  key and page load. It skips 4xx answers, cancelled requests and offline
  readers. Consoles get it from `createConsoleQueryClient`.
- `recoverFromStalePage(release)` reports `vite:preloadError`, which follows a
  deploy, and reloads the page once per release and tab.

Public pages that are mostly text start with `reportStaticErrorsOnDemand`
(`./browser-on-demand`) instead of `initStaticBrowserErrors`. It takes the same
options and downloads the SDK only after something fails.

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
