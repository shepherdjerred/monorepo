import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { BatchSpanProcessor } from "@opentelemetry/sdk-trace";
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";

export type OtelResourceAttributes = Readonly<
  Record<string, string | number | boolean>
>;

export type OtelTracingOptions = {
  /** Logical service name recorded in `service.name` (overridden by `env.OTEL_SERVICE_NAME` when present). */
  readonly serviceName: string;
  /** OTLP HTTP base endpoint (e.g. `http://alloy:4318`). Falls back to `env` when omitted. */
  readonly endpoint?: string | undefined;
  /** Explicit enable/disable switch. Defaults to `true` (still requires a non-empty endpoint). */
  readonly enabled?: boolean | undefined;
  /** Additional OpenTelemetry resource attributes merged with `service.name`. */
  readonly resourceAttributes?: OtelResourceAttributes | undefined;
  /** Optional environment source for `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTLP_ENDPOINT`, `OTEL_SERVICE_NAME`, and `TELEMETRY_ENABLED`. */
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  /** Optional OTLP HTTP trace export timeout in milliseconds. */
  readonly exportTimeoutMillis?: number | undefined;
};

export type OtelTracingHandle = {
  readonly enabled: boolean;
  readonly serviceName: string;
  readonly traceUrl: string | undefined;
  readonly resourceAttributes: OtelResourceAttributes;
  /** Flushes and shuts down the underlying `NodeSDK`. Idempotent; no-op when disabled. */
  readonly shutdown: () => Promise<void>;
};

export type OtelSdkLike = {
  start(): void;
  shutdown(): Promise<void>;
};

export type OtelSdkFactory = (config: {
  readonly serviceName: string;
  readonly traceUrl: string;
  readonly resourceAttributes: OtelResourceAttributes;
  readonly exportTimeoutMillis?: number | undefined;
}) => OtelSdkLike;

/**
 * Resolve the OTLP HTTP base endpoint from canonical `OTEL_EXPORTER_OTLP_ENDPOINT`
 * (or legacy `OTLP_ENDPOINT`). Returns `undefined` when unset or blank.
 */
export function resolveOtlpEndpoint(
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const canonical = env["OTEL_EXPORTER_OTLP_ENDPOINT"]?.trim();
  if (canonical !== undefined && canonical !== "") {
    return canonical;
  }
  const legacy = env["OTLP_ENDPOINT"]?.trim();
  return legacy !== undefined && legacy !== "" ? legacy : undefined;
}

/**
 * Normalize an OTLP HTTP base URL to the `/v1/traces` ingest URL.
 */
export function normalizeOtlpTraceUrl(endpoint: string): string {
  const trimmed = endpoint.trim().replace(/\/+$/u, "");
  if (trimmed.endsWith("/v1/traces")) {
    return trimmed;
  }
  return `${trimmed}/v1/traces`;
}

function defaultCreateSdk(config: {
  readonly serviceName: string;
  readonly traceUrl: string;
  readonly resourceAttributes: OtelResourceAttributes;
  readonly exportTimeoutMillis?: number | undefined;
}): OtelSdkLike {
  const exporter = new OTLPTraceExporter({
    url: config.traceUrl,
    ...(config.exportTimeoutMillis === undefined
      ? {}
      : { timeoutMillis: config.exportTimeoutMillis }),
  });
  return new NodeSDK({
    resource: resourceFromAttributes(config.resourceAttributes),
    spanProcessors: [new BatchSpanProcessor({ exporter })],
    contextManager: new AsyncLocalStorageContextManager(),
  });
}

function resolveServiceName(
  defaultServiceName: string,
  env?: Readonly<Record<string, string | undefined>>,
): string {
  const configured = env?.["OTEL_SERVICE_NAME"]?.trim();
  return configured !== undefined && configured !== ""
    ? configured
    : defaultServiceName;
}

/**
 * Initialize an OpenTelemetry `NodeSDK` configured for OTLP/HTTP trace export.
 *
 * Returns a disabled no-op handle when `enabled` is `false`,
 * `env.TELEMETRY_ENABLED` is `"false"`, or no OTLP endpoint is configured.
 */
export function initOtelTracing(
  options: OtelTracingOptions,
  createSdk: OtelSdkFactory = defaultCreateSdk,
): OtelTracingHandle {
  const serviceName = resolveServiceName(options.serviceName, options.env);
  const resourceAttributes: OtelResourceAttributes = {
    ...options.resourceAttributes,
    [ATTR_SERVICE_NAME]: serviceName,
  };

  const envDisabled =
    options.env?.["TELEMETRY_ENABLED"]?.trim().toLowerCase() === "false";
  const explicitEndpoint = options.endpoint?.trim();
  const endpoint =
    explicitEndpoint !== undefined && explicitEndpoint !== ""
      ? explicitEndpoint
      : options.env === undefined
        ? undefined
        : resolveOtlpEndpoint(options.env);

  if (options.enabled === false || envDisabled || endpoint === undefined) {
    return {
      enabled: false,
      serviceName,
      traceUrl: undefined,
      resourceAttributes,
      shutdown: () => Promise.resolve(),
    };
  }

  const traceUrl = normalizeOtlpTraceUrl(endpoint);
  const sdk = createSdk({
    serviceName,
    traceUrl,
    resourceAttributes,
    exportTimeoutMillis: options.exportTimeoutMillis,
  });
  sdk.start();

  let shutdownPromise: Promise<void> | undefined;
  return {
    enabled: true,
    serviceName,
    traceUrl,
    resourceAttributes,
    shutdown: () => {
      shutdownPromise ??= sdk.shutdown();
      return shutdownPromise;
    },
  };
}
