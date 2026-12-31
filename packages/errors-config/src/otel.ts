import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import {
  resourceAttributesEnvDetector,
  resourceFromAttributes,
  serviceNameEnvDetector,
} from "@opentelemetry/resources";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { BatchSpanProcessor } from "@opentelemetry/sdk-trace";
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

/**
 * The longest a trace export may take, retries included, and the longest
 * `shutdown` waits for the last one. An in-cluster collector acknowledges in
 * milliseconds; one that is down or hung costs a stopping process this much and
 * no more, and a running one drops the batch.
 */
export const TRACE_EXPORT_TIMEOUT_MS = 2000;

export type ServerTracingHandle = {
  readonly enabled: boolean;
  readonly serviceName: string;
  /** Flushes pending spans. Resolves within `TRACE_EXPORT_TIMEOUT_MS`; never rejects. */
  readonly shutdown: () => Promise<void>;
};

/**
 * Settles with `flush`, or after `TRACE_EXPORT_TIMEOUT_MS` if it is still
 * pending. The exporter's own timeout counts only silence, and Bun cannot
 * cancel a connection attempt: without this, a collector that trickles its
 * answer holds a stop for 30 s and one that drops packets for 21 s.
 */
async function flushWithinTimeout(
  serviceName: string,
  flush: Promise<void>,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error("trace export timed out"));
    }, TRACE_EXPORT_TIMEOUT_MS);
  });
  try {
    await Promise.race([flush, timeout]);
  } catch (error) {
    // Losing the last spans must not fail or hold up the service's own stop.
    console.warn(
      JSON.stringify({
        level: "warn",
        message: "trace_flush_failed",
        service: serviceName,
        error: error instanceof Error ? error.message : "unknown error",
      }),
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Initialize OpenTelemetry trace export when `OTEL_EXPORTER_OTLP_ENDPOINT` is
 * set (and `TELEMETRY_ENABLED` is not explicitly `"false"`). Spans leave in the
 * background, so an unreachable collector never fails or delays startup or a
 * request.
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
      new BatchSpanProcessor({
        exporter: new OTLPTraceExporter({
          url: `${endpoint.replace(/\/$/u, "")}/v1/traces`,
          timeoutMillis: TRACE_EXPORT_TIMEOUT_MS,
        }),
      }),
    ],
    // The default detectors also record the command line, process owner,
    // executable path and host identity on every export.
    resourceDetectors: [resourceAttributesEnvDetector, serviceNameEnvDetector],
    contextManager: new AsyncLocalStorageContextManager(),
  });
  sdk.start();

  return {
    enabled: true,
    serviceName,
    shutdown: () => flushWithinTimeout(serviceName, sdk.shutdown()),
  };
}
