import type { Bootstrap } from "./config.ts";
import {
  flushServerErrors,
  initServerErrorReporting,
  reportServerError,
} from "@shepherdjerred/bugsink-config/server";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { BatchSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";

let sdk: NodeSDK | undefined;

function startOtlpSdk(endpoint: string): NodeSDK {
  const exporter = new OTLPTraceExporter({
    url: `${endpoint.replace(/\/$/u, "")}/v1/traces`,
  });
  const instance = new NodeSDK({
    resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: "orange" }),
    spanProcessors: [new BatchSpanProcessor(exporter)],
    contextManager: new AsyncLocalStorageContextManager(),
  });
  instance.start();
  return instance;
}

export function initializeObservability(config: Bootstrap): void {
  initServerErrorReporting({
    ERRORS_DSN: config.ERRORS_DSN,
    BUGSINK_DSN: config.BUGSINK_DSN,
    ENVIRONMENT: config.ENVIRONMENT,
    VERSION: config.VERSION,
  });
  if (config.OTEL_EXPORTER_OTLP_ENDPOINT !== undefined) {
    sdk = startOtlpSdk(config.OTEL_EXPORTER_OTLP_ENDPOINT);
  }
}

export function reportError(
  error: unknown,
  context?: Parameters<typeof reportServerError>[1],
): void {
  reportServerError(error, context);
}

export async function shutdownObservability(): Promise<void> {
  await Promise.all([sdk?.shutdown(), flushServerErrors()]);
  sdk = undefined;
}
