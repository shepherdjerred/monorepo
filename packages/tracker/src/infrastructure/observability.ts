import * as Sentry from "@sentry/bun";
import {
  reportingOptionsFromEnv,
  resolveErrorsDsn,
  type ErrorContext,
} from "@shepherdjerred/bugsink-config/server";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { BatchSpanProcessor } from "@opentelemetry/sdk-trace";
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";
import type { Bootstrap } from "./config.ts";

let sdk: NodeSDK | undefined;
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
    BUGSINK_DSN: config.BUGSINK_DSN,
    ENVIRONMENT: config.ENVIRONMENT,
    VERSION: config.VERSION,
  });
  enabled = telemetryEnabled;
  if (!enabled) return;
  if (config.OTEL_EXPORTER_OTLP_ENDPOINT === undefined)
    throw new Error("Tracing requires an OTLP endpoint");
  sdk = new NodeSDK({
    resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: "tracker" }),
    spanProcessors: [
      new BatchSpanProcessor({
        exporter: new OTLPTraceExporter({
          url: `${config.OTEL_EXPORTER_OTLP_ENDPOINT.replace(/\/$/u, "")}/v1/traces`,
        }),
      }),
    ],
    contextManager: new AsyncLocalStorageContextManager(),
  });
  sdk.start();
}
export function reportError(error: unknown, tags: ErrorContext = {}) {
  if (reportingDsn !== undefined) Sentry.captureException(error, { tags });
}
export async function shutdownObservability() {
  await Promise.all([
    sdk?.shutdown(),
    reportingDsn === undefined ? undefined : Sentry.flush(2000),
  ]);
}
