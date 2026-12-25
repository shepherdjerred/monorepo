import {
  captureException,
  flush,
  init,
  bunHttpServerIntegration,
  bunServerIntegration,
  httpIntegration,
} from "@sentry/bun";
import type { DataCollection, ErrorEvent, Integration } from "@sentry/core";
import { errorsDataCollection } from "./index.ts";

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
  init({
    ...errorsServerOptions({
      dsn,
      environment: env["ENVIRONMENT"] ?? "production",
      release: env["VERSION"],
    }),
    defaultIntegrations: false,
    enableOpenTelemetrySetup: false,
    beforeSend: (event) => sanitizeServerError(event),
  });
  reportingDsn = dsn;
}

export function sanitizeServerError(
  event: ErrorEvent,
  replacement = "Error details redacted",
): ErrorEvent {
  delete event.request;
  delete event.user;
  delete event.breadcrumbs;
  delete event.extra;
  delete event.tags;
  delete event.contexts;
  delete event.message;
  delete event.transaction;
  delete event.server_name;
  delete event.logentry;
  for (const exception of event.exception?.values ?? []) {
    exception.value = replacement;
    for (const frame of exception.stacktrace?.frames ?? []) delete frame.vars;
  }
  return event;
}

/** Shared private error policy for services retaining their SDK integrations. */
export function privateServerErrorOptions(
  environment: string,
  replacement: string,
) {
  return {
    ...errorsServerOptions({
      dsn: resolveErrorsDsn(Bun.env),
      environment,
      release: Bun.env["VERSION"],
    }),
    enableOpenTelemetrySetup: false as const,
    beforeSend: (event: ErrorEvent) => sanitizeServerError(event, replacement),
  };
}

export function reportServerError(error: unknown): void {
  if (reportingDsn !== undefined) captureException(error);
}

export async function flushServerErrors(): Promise<void> {
  if (reportingDsn !== undefined) await flush(2000);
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
      `Unsupported Sentry SDK environment variables: ${present.join(", ")}. Configure Bugsink through BUGSINK_* settings.`,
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
