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
import { BatchSpanProcessor } from "@opentelemetry/sdk-trace";
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";

let sdk: NodeSDK | undefined;

export function initializeObservability(config: Bootstrap): void {
  initServerErrorReporting({
    ERRORS_DSN: resolveErrorsDsn(),
    ENVIRONMENT: config.ENVIRONMENT,
    VERSION: config.VERSION,
  });
  if (config.OTEL_EXPORTER_OTLP_ENDPOINT !== undefined) {
    sdk = new NodeSDK({
      resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: "antispam" }),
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
}

export function reportError(error: unknown): void {
  reportServerError(error);
}

export async function shutdownObservability(): Promise<void> {
  await Promise.all([sdk?.shutdown(), flushServerErrors()]);
  sdk = undefined;
}
