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

let financeTelemetrySdk: NodeSDK | undefined;

export function initializeObservability(config: Bootstrap): void {
  initServerErrorReporting({
    ERRORS_DSN: resolveErrorsDsn(),
    ENVIRONMENT: config.ENVIRONMENT,
    VERSION: config.VERSION,
  });

  const endpoint = config.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (endpoint === undefined) {
    return;
  }

  const trimmed = endpoint.endsWith("/") ? endpoint.slice(0, -1) : endpoint;
  const spanProcessor = new BatchSpanProcessor(
    new OTLPTraceExporter({ url: `${trimmed}/v1/traces` }),
  );
  const resource = resourceFromAttributes({ [ATTR_SERVICE_NAME]: "finance" });
  const contextManager = new AsyncLocalStorageContextManager();

  financeTelemetrySdk = new NodeSDK({
    resource,
    spanProcessors: [spanProcessor],
    contextManager,
  });
  financeTelemetrySdk.start();
}

export function reportError(error: unknown): void {
  reportServerError(error);
}

export async function shutdownObservability(): Promise<void> {
  const sdk = financeTelemetrySdk;
  financeTelemetrySdk = undefined;
  await Promise.all([sdk?.shutdown(), flushServerErrors()]);
}
