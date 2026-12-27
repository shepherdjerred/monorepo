# First-party Errors and OpenTelemetry configuration

`@shepherdjerred/bugsink-config` owns the shared first-party Errors data
collection policy (Sentry envelope SDK), the credential-only scrubber and its
cross-language contract cases, error-cause diagnostics, and the shared Bun
OpenTelemetry tracing bootstrap. Its root export is pure and browser-safe.

## Exports

| Subpath                                           | Runtime    | Purpose                                                                                                                                                                                                                                             |
| ------------------------------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@shepherdjerred/bugsink-config`                  | Universal  | `errorsBrowserOptions`, `errorsDataCollection` (plus legacy `bugsink*` aliases)                                                                                                                                                                     |
| `@shepherdjerred/bugsink-config/server`           | Bun server | `initServerErrorReporting`, `reportingServerOptions`, `reportingOptionsFromEnv`, `prepareServerError`, `reportServerError`, `flushServerErrors`, `runWithServerErrors`, `resolveErrorsDsn`, `resolveTemporalErrorsDsn`, `assertNoSentryEnvironment` |
| `@shepherdjerred/bugsink-config/browser`          | Browser    | `initStaticBrowserErrors`, `prepareBrowserError`, `isThirdPartyBrowserError`, `sanitizeBrowserStackFrames`, `reportCaughtBrowserError`                                                                                                              |
| `@shepherdjerred/bugsink-config/diagnostics`      | Universal  | `errorDiagnostics` — extracts PostgreSQL, Prisma, SQLite, HTTP, and exit codes across cause chains and `AggregateError` trees                                                                                                                       |
| `@shepherdjerred/bugsink-config/scrub`            | Universal  | `scrubErrorEvent`, `scrubText`, `scrubValue`, `removeCredentials`, `isSecretKey`                                                                                                                                                                    |
| `@shepherdjerred/bugsink-config/scrub-cases.json` | Contract   | Language-neutral scrubbing test cases run in TypeScript, Rust, Go, Swift, Java, C#, and PHP                                                                                                                                                         |
| `@shepherdjerred/bugsink-config/otel`             | Bun server | `initServerTracing`, `resolveOtlpEndpoint`, `TRACE_EXPORT_TIMEOUT_MS`                                                                                                                                                                               |

## Credential-only scrubbing (`./scrub` and `scrub-cases.json`)

Events keep the full error message, full cause chain, source lines, tags, and
context so incidents can be diagnosed from the event alone. Only credentials are
removed:

- Passwords, tokens, API keys, secrets, cookies, `Authorization` headers, and
  credentials embedded in URLs (`user:pass@host`, sensitive query parameters).
- Request bodies, raw HTTP headers, stack-frame local variables, and every user
  field except `id` are never sent (`errorsDataCollection()`).

`scrubErrorEvent` runs in `beforeSend` for both server (`prepareServerError`)
and browser (`prepareBrowserError`) helpers. `contracts/scrub-cases.json`
(exported as `@shepherdjerred/bugsink-config/scrub-cases.json`) is the single
source of truth for scrubbing behavior; add a test case there whenever you add
or change a redaction rule so every language implementation stays in lockstep.

## Cause chains, diagnostics, and OpenTelemetry trace linkage

- **Full cause chains & source lines:** `serverErrorIntegrations()` enables
  `linkedErrorsIntegration()`, `contextLinesIntegration()`,
  `nodeContextIntegration()`, `onUncaughtExceptionIntegration()`, and
  `onUnhandledRejectionIntegration({ mode: "strict" })`. Unhandled crashes are
  reported and the process still exits with status 1.
- **Structured error codes (`./diagnostics`):** `errorDiagnostics` walks the
  entire `cause` chain and `AggregateError.errors` tree (nearest first) and
  attaches searchable tags for `postgresCode` (SQLSTATE), `prismaCode` (`Pxxxx`),
  `sqliteCode`, `sqliteErrno`, `httpStatus`, `exitCode`, and `errorCode`.
- **Active OpenTelemetry trace linkage:** `prepareServerError` reads the active
  OpenTelemetry span via `@opentelemetry/api` and records its real `trace_id`
  and `span_id` on `event.contexts.trace`. When no span is active, it strips any
  synthetic trace context invented by the Sentry SDK so links never point to a
  nonexistent trace.
- **No synthetic stack traces:** Both server and browser option factories set
  `attachStacktrace: false`, `sendClientReports: false`, and disable session
  tracking so `captureMessage` keeps its real title and only error envelopes are
  sent.

## Server, console, and CLI helpers (`./server`)

Work that runs again and again, such as a poll, a queue tick, or a readiness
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
interval, and reporter for tests. Report each 5xx once, at the outermost place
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
`BUGSINK_DSN`), `VERSION` (release), and `ENVIRONMENT` explicitly from their
bootstrap configuration. The canonical name wins when both are set, and a blank
value counts as unset. Hub resolves its second, Temporal-project DSN with
`resolveTemporalErrorsDsn` (`TEMPORAL_ERRORS_DSN`, then `TEMPORAL_BUGSINK_DSN`);
the two pairs never substitute for each other. `errorsServerOptions` rejects any
ambient `SENTRY_*` environment variables and keeps Sentry SDK tracing off.

### Hosted Bun server

```ts
import {
  flushServerErrors,
  initServerErrorReporting,
  reportServerError,
  resolveErrorsDsn,
} from "@shepherdjerred/bugsink-config/server";

initServerErrorReporting({
  ERRORS_DSN: resolveErrorsDsn(Bun.env),
  ENVIRONMENT: "production",
  VERSION: Bun.env["VERSION"],
});

try {
  await syncFeed(feedId);
} catch (error) {
  reportServerError(error, {
    operation: "sync-feed",
    route: "/api/feeds/:id",
    requestId,
  });
  throw error;
}
```

Operator consoles built on `@shepherdjerred/console-server` pass
`errorReporting: consoleErrorReportingFromEnv()` to `createConsoleServer(...)`,
which wraps `reportingServerOptions`, attaches route/request context on 5xx
errors, and flushes on shutdown.

### Short-lived CLIs and daemons

Wrap short-lived commands and scheduled scripts with `runWithServerErrors` so
startup or top-level failures are reported and flushed before exit:

```ts
import { runWithServerErrors } from "@shepherdjerred/bugsink-config/server";

await runWithServerErrors(async () => {
  await runCommand();
});
```

Long-lived local daemons call `initServerErrorReporting()` on startup, report
operational failures with `reportServerError(error, { operation })`, and call
`flushServerErrors()` during graceful shutdown. Never report CLI usage errors or
raw command arguments.

## Browser helpers (`./browser`)

For static sites and standalone web apps, call `initStaticBrowserErrors` before
mounting the application so startup errors are captured. It only initializes on
explicitly declared production hosts:

```ts
import {
  initStaticBrowserErrors,
  reportCaughtBrowserError,
} from "@shepherdjerred/bugsink-config/browser";

initStaticBrowserErrors({
  dsn: "https://<publicKey>@logging.sjer.red/<projectId>",
  service: "my-site",
  hostname: location.hostname,
  allowedHosts: ["example.sjer.red"],
  production: import.meta.env.PROD,
  release: import.meta.env["VITE_RELEASE"],
});
```

`prepareBrowserError` adds `route` (pathname without query/fragment), `service`,
and `surface: "browser"`, strips URL query strings and stack-frame locals, runs
`scrubErrorEvent`, keeps first-party caught errors even without a stack, and
drops browser-extension and stackless third-party global noise. Operator
consoles use `initConsoleBrowserErrors` from
`@shepherdjerred/console-client/error-reporting` for the same policy wired to
`CONSOLE_ERROR_PROJECTS`. Call `reportCaughtBrowserError` inside React error
boundaries.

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
