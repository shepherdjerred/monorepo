import type { Bootstrap } from "./config.ts";
import {
  flushServerErrors,
  initServerErrorReporting,
  reportServerError,
  resolveErrorsDsn,
} from "@shepherdjerred/errors-config/server";
import {
  initOtelTracing,
  type OtelTracingHandle,
} from "@shepherdjerred/otel-ts";

let tracing: OtelTracingHandle | undefined;

export function initializeObservability(config: Bootstrap): void {
  initServerErrorReporting({
    ERRORS_DSN: resolveErrorsDsn(),
    ENVIRONMENT: config.ENVIRONMENT,
    VERSION: config.VERSION,
  });
  tracing = initOtelTracing({
    serviceName: "antispam",
    endpoint: config.OTEL_EXPORTER_OTLP_ENDPOINT,
  });
}

export function reportError(error: unknown): void {
  reportServerError(error);
}

export async function shutdownObservability(): Promise<void> {
  const active = tracing;
  tracing = undefined;
  await Promise.all([active?.shutdown(), flushServerErrors()]);
}
