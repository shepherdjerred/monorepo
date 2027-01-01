import * as bugsink from "@shepherdjerred/errors-config/server";
import {
  initOtelTracing,
  type OtelTracingHandle,
} from "@shepherdjerred/otel-ts";
import type { Bootstrap } from "./config.ts";

let financeTelemetry: OtelTracingHandle | undefined;

export function initializeObservability(config: Bootstrap): void {
  bugsink.initServerErrorReporting({
    ERRORS_DSN: bugsink.resolveErrorsDsn(),
    ENVIRONMENT: config.ENVIRONMENT,
    VERSION: config.VERSION,
  });

  financeTelemetry = initOtelTracing({
    serviceName: "finance",
    endpoint: config.OTEL_EXPORTER_OTLP_ENDPOINT,
  });
}

export function reportError(error: unknown): void {
  bugsink.reportServerError(error);
}

export async function shutdownObservability(): Promise<void> {
  const active = financeTelemetry;
  financeTelemetry = undefined;
  await Promise.all([active?.shutdown(), bugsink.flushServerErrors()]);
}
