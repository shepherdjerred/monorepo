import type { Bootstrap } from "./config.ts";
import {
  flushServerErrors,
  initServerErrorReporting,
  reportServerError,
  resolveErrorsDsn,
} from "@shepherdjerred/bugsink-config/server";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { BatchSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";

let otelSdk: NodeSDK | null = null;

function buildOtelSdk(serviceName: string, otlpEndpoint: string): NodeSDK {
  const traceUrl = `${otlpEndpoint.replace(/\/+$/u, "")}/v1/traces`;
  const exporter = new OTLPTraceExporter({ url: traceUrl });
  return new NodeSDK({
    contextManager: new AsyncLocalStorageContextManager(),
    resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: serviceName }),
    spanProcessors: [new BatchSpanProcessor(exporter)],
  });
}

export function initializeObservability(cfg: Bootstrap): void {
  initServerErrorReporting({
    ENVIRONMENT: cfg.ENVIRONMENT,
    ERRORS_DSN: resolveErrorsDsn(),
    VERSION: cfg.VERSION,
  });
  if (cfg.OTEL_EXPORTER_OTLP_ENDPOINT === undefined) {
    return;
  }
  otelSdk = buildOtelSdk("mailbox", cfg.OTEL_EXPORTER_OTLP_ENDPOINT);
  otelSdk.start();
}

export const reportError = (err: unknown): void => {
  reportServerError(err);
};

export async function shutdownObservability(): Promise<void> {
  const active = otelSdk;
  otelSdk = null;
  await Promise.all([active?.shutdown(), flushServerErrors()]);
}
