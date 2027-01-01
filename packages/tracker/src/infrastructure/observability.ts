import * as Sentry from "@sentry/bun";
import {
  reportingOptionsFromEnv,
  resolveErrorsDsn,
  type ErrorContext,
} from "@shepherdjerred/errors-config/server";
import {
  initOtelTracing,
  type OtelTracingHandle,
} from "@shepherdjerred/otel-ts";
import type { Bootstrap } from "./config.ts";

let tracing: OtelTracingHandle | undefined;
let enabled = false;
let reportingDsn: string | undefined;

export function initTrackerErrorReporting(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): void {
  const dsn = resolveErrorsDsn(env);
  if (dsn === undefined) return;
  if (reportingDsn !== undefined) {
    if (reportingDsn !== dsn) {
      throw new Error(
        "Tracker error reporter already initialized with a different DSN",
      );
    }
    return;
  }
  Sentry.init(reportingOptionsFromEnv(env));
  reportingDsn = dsn;
}

export async function runWithTrackerErrors(
  operation: () => Promise<void>,
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): Promise<void> {
  initTrackerErrorReporting(env);
  try {
    await operation();
  } catch (error) {
    reportError(error);
    if (reportingDsn !== undefined) await Sentry.flush(2000);
    throw error;
  }
}

export function initializeObservability(
  config: Bootstrap,
  telemetryEnabled: boolean,
) {
  initTrackerErrorReporting({
    ERRORS_DSN: config.ERRORS_DSN,
    ENVIRONMENT: config.ENVIRONMENT,
    VERSION: config.VERSION,
  });
  enabled = telemetryEnabled;
  if (!enabled) return;
  if (config.OTEL_EXPORTER_OTLP_ENDPOINT === undefined)
    throw new Error("Tracing requires an OTLP endpoint");
  tracing = initOtelTracing({
    serviceName: "tracker",
    endpoint: config.OTEL_EXPORTER_OTLP_ENDPOINT,
  });
}
export function reportError(error: unknown, tags: ErrorContext = {}) {
  if (reportingDsn !== undefined) Sentry.captureException(error, { tags });
}
export async function shutdownObservability() {
  const active = tracing;
  tracing = undefined;
  await Promise.all([
    active?.shutdown(),
    reportingDsn === undefined ? undefined : Sentry.flush(2000),
  ]);
}
