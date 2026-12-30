import * as bugsink from "@shepherdjerred/bugsink-config/server";
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";
import { BatchSpanProcessor } from "@opentelemetry/sdk-trace";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import type { Bootstrap } from "./config.ts";

let financeTelemetrySdk: NodeSDK | undefined;

export function initializeObservability(config: Bootstrap): void {
  bugsink.initServerErrorReporting({
    ERRORS_DSN: bugsink.resolveErrorsDsn(),
    ENVIRONMENT: config.ENVIRONMENT,
    VERSION: config.VERSION,
  });

  const endpoint = config.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (endpoint === undefined) {
    return;
  }

  const trimmed = endpoint.endsWith("/") ? endpoint.slice(0, -1) : endpoint;
  const spanProcessor = new BatchSpanProcessor({
    exporter: new OTLPTraceExporter({ url: `${trimmed}/v1/traces` }),
  });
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
  bugsink.reportServerError(error);
}

export async function shutdownObservability(): Promise<void> {
  const sdk = financeTelemetrySdk;
  financeTelemetrySdk = undefined;
  await Promise.all([sdk?.shutdown(), bugsink.flushServerErrors()]);
}
