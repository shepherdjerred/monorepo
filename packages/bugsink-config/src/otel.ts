import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { BatchSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";

export const DEFAULT_OTLP_GATEWAY_ENDPOINT =
  "http://alloy-gateway.alloy-gateway.svc.cluster.local:4318";

/**
 * Resolve the OTLP HTTP base endpoint from canonical `OTEL_EXPORTER_OTLP_ENDPOINT`
 * (or legacy `OTLP_ENDPOINT`). Returns `undefined` when unset or blank.
 */
export function resolveOtlpEndpoint(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): string | undefined {
  const canonical = env["OTEL_EXPORTER_OTLP_ENDPOINT"]?.trim();
  if (canonical !== undefined && canonical !== "") return canonical;
  const legacy = env["OTLP_ENDPOINT"]?.trim();
  return legacy !== undefined && legacy !== "" ? legacy : undefined;
}

export type ServerTracingHandle = {
  readonly enabled: boolean;
  readonly serviceName: string;
  readonly shutdown: () => Promise<void>;
};

/**
 * Initialize OpenTelemetry trace export when `OTEL_EXPORTER_OTLP_ENDPOINT` is
 * set (and `TELEMETRY_ENABLED` is not explicitly `"false"`).
 */
export function initServerTracing(options: {
  readonly serviceName: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}): ServerTracingHandle {
  const env = options.env ?? Bun.env;
  const configuredServiceName = env["OTEL_SERVICE_NAME"]?.trim();
  const serviceName =
    configuredServiceName !== undefined && configuredServiceName !== ""
      ? configuredServiceName
      : options.serviceName;
  const endpoint = resolveOtlpEndpoint(env);
  const disabled = env["TELEMETRY_ENABLED"]?.trim().toLowerCase() === "false";

  if (disabled || endpoint === undefined) {
    return {
      enabled: false,
      serviceName,
      shutdown: () => Promise.resolve(),
    };
  }

  const sdk = new NodeSDK({
    resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: serviceName }),
    spanProcessors: [
      new BatchSpanProcessor(
        new OTLPTraceExporter({
          url: `${endpoint.replace(/\/$/u, "")}/v1/traces`,
        }),
      ),
    ],
    contextManager: new AsyncLocalStorageContextManager(),
  });
  sdk.start();

  return {
    enabled: true,
    serviceName,
    shutdown: async () => {
      await sdk.shutdown();
    },
  };
}
