import {
  flushServerErrors,
  initServerErrorReporting,
  resolveErrorsDsn,
} from "@shepherdjerred/errors-config/server";
import {
  initOtelTracing,
  type OtelTracingHandle,
} from "@shepherdjerred/otel-ts";
import type { Bootstrap } from "./config.ts";

let otelTracing: OtelTracingHandle | undefined;

export function initializeObservability(cfg: Bootstrap): void {
  initServerErrorReporting({
    ENVIRONMENT: cfg.ENVIRONMENT,
    ERRORS_DSN: resolveErrorsDsn(),
    VERSION: cfg.VERSION,
  });
  otelTracing = initOtelTracing({
    serviceName: "mailbox",
    endpoint: cfg.OTEL_EXPORTER_OTLP_ENDPOINT,
  });
}

export async function shutdownObservability(): Promise<void> {
  const active = otelTracing;
  otelTracing = undefined;
  await Promise.all([active?.shutdown(), flushServerErrors()]);
}
