import {
  captureException,
  contextLinesIntegration,
  flush,
  init,
  isInitialized,
  bunHttpServerIntegration,
  bunServerIntegration,
  functionToStringIntegration,
  httpIntegration,
  linkedErrorsIntegration,
  nodeContextIntegration,
  onUncaughtExceptionIntegration,
  onUnhandledRejectionIntegration,
} from "@sentry/bun";
import { trace } from "@opentelemetry/api";
import type {
  DataCollection,
  ErrorEvent,
  EventHint,
  Integration,
} from "@sentry/core";
import { errorDiagnostics } from "./diagnostics.ts";
import { errorsDataCollection } from "./index.ts";
import { removeCredentials, scrubErrorEvent } from "./scrub.ts";

let reportingDsn: string | undefined;

type Environment = Readonly<Record<string, string | undefined>>;

/** The first non-blank value; a blank variable counts as unset. */
function firstConfigured(
  env: Environment,
  names: readonly string[],
): string | undefined {
  for (const name of names) {
    const value = env[name]?.trim();
    if (value !== undefined && value !== "") return value;
  }
  return undefined;
}

/**
 * Resolve the process's own Errors DSN from canonical `ERRORS_DSN`, falling
 * back to legacy `BUGSINK_DSN`. The canonical name wins when both are set.
 */
export function resolveErrorsDsn(
  env: Environment = Bun.env,
): string | undefined {
  return firstConfigured(env, ["ERRORS_DSN", "BUGSINK_DSN"]);
}

/**
 * Resolve the Temporal project's DSN, which Hub holds beside its own. It never
 * falls back to `ERRORS_DSN`: that names a different project.
 */
export function resolveTemporalErrorsDsn(
  env: Environment = Bun.env,
): string | undefined {
  return firstConfigured(env, ["TEMPORAL_ERRORS_DSN", "TEMPORAL_BUGSINK_DSN"]);
}

/** Parsed origin, key, and project ID from a Sentry/Errors DSN. */
export type ParsedErrorsDsn = {
  readonly origin: string;
  readonly publicKey: string;
  readonly projectId: number;
};

/** Parse a canonical Errors/Sentry DSN (`https://<key>@<host>/<projectId>`). */
export function parseErrorsDsn(dsn: string): ParsedErrorsDsn | null {
  try {
    const parsed = new URL(dsn);
    const publicKey = parsed.username.trim();
    const firstSegment = parsed.pathname.split("/").find((s) => s.length > 0);
    if (
      firstSegment === undefined ||
      publicKey.length === 0 ||
      !/^\d+$/u.test(firstSegment)
    ) {
      return null;
    }
    const projectId = Number.parseInt(firstSegment, 10);
    if (!Number.isSafeInteger(projectId) || projectId <= 0) {
      return null;
    }
    return { origin: parsed.origin, publicKey, projectId };
  } catch {
    return null;
  }
}

export type ErrorCheckInFetch = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export type ErrorCheckInOptions = {
  readonly dsn: string | undefined;
  readonly component: string;
  readonly release: string | undefined;
  readonly environment?: string | undefined;
  readonly fetchImpl?: ErrorCheckInFetch | undefined;
  readonly timeoutMs?: number | undefined;
};

/**
 * Send a fire-and-forget startup check-in to Errors so Delivery and operators
 * can confirm this component + release booted with error reporting wired.
 * Never throws, never delays or crashes process startup.
 */
export async function sendErrorCheckIn(
  options: ErrorCheckInOptions,
): Promise<boolean> {
  const { dsn, component, release } = options;
  if (
    dsn === undefined ||
    release === undefined ||
    release.trim().length === 0 ||
    component.trim().length === 0
  ) {
    return false;
  }
  const parsed = parseErrorsDsn(dsn);
  if (parsed === null) {
    return false;
  }
  const fetchFn: ErrorCheckInFetch = options.fetchImpl ?? fetch;
  const trimmedEnv = options.environment?.trim();
  const environment =
    trimmedEnv !== undefined && trimmedEnv.length > 0
      ? trimmedEnv
      : "production";
  try {
    const response = await fetchFn(
      `${parsed.origin}/api/${String(parsed.projectId)}/check-ins`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${parsed.publicKey}`,
        },
        body: JSON.stringify({
          component: component.trim(),
          release: release.trim(),
          environment,
        }),
        signal: AbortSignal.timeout(options.timeoutMs ?? 3000),
      },
    );
    return response.ok;
  } catch {
    return false;
  }
}

/** Initialize before importing application code so startup errors are captured. */
export function initServerErrorReporting(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): void {
  const dsn = resolveErrorsDsn(env);
  if (dsn === undefined) return;
  if (reportingDsn !== undefined) {
    if (reportingDsn !== dsn)
      throw new Error(
        "Server reporter already initialized with a different DSN",
      );
    return;
  }
  const component = firstConfigured(env, ["OTEL_SERVICE_NAME", "SERVICE_NAME"]);
  init(
    reportingServerOptions({
      dsn,
      environment: env["ENVIRONMENT"] ?? "production",
      release: env["VERSION"],
      ...(component === undefined ? {} : { component }),
    }),
  );
  reportingDsn = dsn;
}

/** Facts about the work that failed. They become searchable tags. */
export type ErrorContext = Readonly<
  Record<string, string | number | boolean | undefined>
>;

/**
 * Prepare an event for Errors: add the codes of the original error and the
 * active trace, then remove credentials.
 */
export function prepareServerError(
  event: ErrorEvent,
  hint?: EventHint,
): ErrorEvent {
  try {
    // A thrown object can have throwing accessors. Still send the event.
    event.tags = {
      ...errorDiagnostics(hint?.originalException),
      ...event.tags,
    };
  } catch {
    event.tags = { ...event.tags };
  }
  const span = trace.getActiveSpan()?.spanContext();
  // Without a span the SDK invents a trace ID that leads nowhere.
  const { trace: _invented, ...contexts } = event.contexts ?? {};
  event.contexts =
    span === undefined
      ? contexts
      : {
          ...contexts,
          trace: { trace_id: span.traceId, span_id: span.spanId },
        };
  return scrubErrorEvent(event);
}

/**
 * The integrations every server needs and no more: crashes, causes, source
 * lines and runtime details. Request hooks stay off because each server
 * reports its own failures, and would otherwise report them twice.
 *
 * `strict` keeps Bun's own behavior of exiting on an unhandled rejection.
 */
export function serverErrorIntegrations(): Integration[] {
  return [
    functionToStringIntegration(),
    linkedErrorsIntegration(),
    contextLinesIntegration(),
    nodeContextIntegration(),
    onUncaughtExceptionIntegration(),
    onUnhandledRejectionIntegration({ mode: "strict" }),
  ];
}

/** Complete SDK options for a server that reports its own request failures. */
export function reportingServerOptions(config: {
  readonly dsn: string | undefined;
  readonly environment: string;
  readonly release: string | undefined;
  readonly component?: string | undefined;
}) {
  if (
    config.component !== undefined &&
    config.dsn !== undefined &&
    config.release !== undefined
  ) {
    void sendErrorCheckIn({
      dsn: config.dsn,
      component: config.component,
      release: config.release,
      environment: config.environment,
    });
  }
  return {
    ...errorsServerOptions(config),
    defaultIntegrations: serverErrorIntegrations(),
    enableOpenTelemetrySetup: false as const,
    beforeSend: prepareServerError,
  };
}

/** The same options, read from a server's bootstrap environment. */
export function reportingOptionsFromEnv(
  env: Environment = Bun.env,
  environment: string = env["ENVIRONMENT"] ?? "production",
) {
  return reportingServerOptions({
    dsn: resolveErrorsDsn(env),
    environment,
    release: env["VERSION"],
  });
}

/**
 * Report a handled failure. It works in every process that has started the
 * SDK, whichever way it did so, and does nothing in one that has not.
 */
export function reportServerError(
  error: unknown,
  context: ErrorContext = {},
): void {
  if (isInitialized()) captureException(error, { tags: context });
}

export async function flushServerErrors(): Promise<void> {
  if (isInitialized()) await flush(2000);
}

/**
 * Facts about a failure that can repeat. `operation` is a fixed name, never
 * one built from a request: it is what the limit counts by.
 */
export type RepeatingFailureContext = ErrorContext & {
  readonly operation: string;
};

/** Logs a failure as `message`, and reports it unless it did so recently. */
export type ReportRepeatingFailure = (
  message: string,
  error: unknown,
  context: RepeatingFailureContext,
) => void;

const REPEATING_FAILURE_INTERVAL_MS = 60 * 60 * 1000;

/**
 * For work that runs again and again, such as a poll or a retried webhook. It
 * logs every failure but reports each operation at most once per interval, so
 * a dependency that stays down is one event an hour and not one per attempt.
 */
export function createRepeatingFailureReporter({
  now = Date.now,
  intervalMs = REPEATING_FAILURE_INTERVAL_MS,
  report = reportServerError,
}: {
  readonly now?: () => number;
  readonly intervalMs?: number;
  readonly report?: (error: unknown, context: ErrorContext) => void;
} = {}): ReportRepeatingFailure {
  const reportedAt = new Map<string, number>();
  return (message, error, context) => {
    console.error(
      JSON.stringify({
        ...context,
        level: "error",
        message,
        error: removeCredentials(
          error instanceof Error ? error.message : String(error),
        ),
      }),
    );
    const last = reportedAt.get(context.operation);
    const time = now();
    if (last !== undefined && time - last < intervalMs) return;
    reportedAt.set(context.operation, time);
    report(error, context);
  };
}

/** The process's own limiter. */
export const reportRepeatingFailure: ReportRepeatingFailure =
  createRepeatingFailureReporter();

/**
 * Report a first-party caller whose credential was refused. A refused machine
 * is our own misconfiguration, but it retries, so it is limited like any other
 * repeating failure. Never pass the credential.
 */
export function reportRejectedMachine(
  context: RepeatingFailureContext,
  report: ReportRepeatingFailure = reportRepeatingFailure,
): void {
  report(
    "machine_credential_rejected",
    new Error(`Machine credential rejected: ${context.operation}`),
    context,
  );
}

export async function runWithServerErrors(
  operation: () => Promise<void>,
): Promise<void> {
  initServerErrorReporting();
  try {
    await operation();
  } catch (error) {
    reportServerError(error);
    await flushServerErrors();
    throw error;
  }
}

/**
 * Fail when any `SENTRY_*` variable is set. The Node SDK falls back to these
 * for undefined options and reads trace propagation ones unconditionally, so
 * Bugsink configuration must come only from the application's `BUGSINK_*`
 * settings.
 */
export function assertNoSentryEnvironment(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): void {
  const present = Object.keys(env)
    .filter((key) => key.startsWith("SENTRY_") && env[key] !== undefined)
    .toSorted();
  if (present.length > 0) {
    throw new Error(
      `Unsupported Sentry SDK environment variables: ${present.join(", ")}. Configure error reporting through ERRORS_DSN (or legacy BUGSINK_DSN).`,
    );
  }
}

function bugsinkServerIntegrations(defaults: Integration[]): Integration[] {
  return defaults.flatMap((integration) => {
    switch (integration.name) {
      case "ProcessSession":
        return [];
      case "BunServer":
        return [bunServerIntegration({ sessions: false })];
      case "Http":
        return [httpIntegration({ sessions: false })];
      case "BunHttpServer":
        return [bunHttpServerIntegration({ sessions: false })];
      default:
        return [integration];
    }
  });
}

/**
 * Explicit Sentry SDK options for Bun Bugsink clients. Tracing stays
 * unset: any `tracesSampleRate`, including 0, enables SDK span recording, and
 * traces belong to the repository's OpenTelemetry pipeline.
 *
 * `attachStacktrace` is false, the SDK v10 default: SDK v11 defaults it to
 * true, which turns every `captureMessage` into a synthetic exception that
 * Bugsink titles by its top frame instead of the message.
 *
 * `sendClientReports` is false and session tracking is disabled on server
 * integrations because Bugsink/Errors only ingests error events; session and
 * client-report envelopes are ignored on ingest.
 */
export function errorsServerOptions({
  dsn,
  environment,
  release,
  env = Bun.env,
}: {
  dsn: string | undefined;
  environment: string;
  release: string | undefined;
  env?: Readonly<Record<string, string | undefined>>;
}): {
  dsn: string | undefined;
  environment: string;
  release: string | undefined;
  debug: false;
  attachStacktrace: false;
  sendClientReports: false;
  dataCollection: DataCollection;
  integrations: (defaults: Integration[]) => Integration[];
} {
  assertNoSentryEnvironment(env);
  return {
    dsn,
    environment,
    release,
    debug: false,
    attachStacktrace: false,
    sendClientReports: false,
    dataCollection: errorsDataCollection(),
    integrations: bugsinkServerIntegrations,
  };
}

export const bugsinkServerOptions = errorsServerOptions;
