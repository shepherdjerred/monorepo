import { trace } from "@opentelemetry/api";
import {
  initServerTracing,
  resolveOtlpEndpoint,
  type ServerTracingHandle,
} from "@shepherdjerred/bugsink-config/otel";
import { z } from "zod";

export type ConsoleTracingOptions = {
  /** Override auto-detection (`OTEL_EXPORTER_OTLP_ENDPOINT`). */
  readonly enabled?: boolean;
  /** Override `OTEL_EXPORTER_OTLP_ENDPOINT` for this server. */
  readonly endpoint?: string;
  /** Override `OTEL_SERVICE_NAME` / console server `name`. */
  readonly serviceName?: string;
  /** Environment source for OTLP bootstrap variables. @default Bun.env */
  readonly env?: Readonly<Record<string, string | undefined>>;
};

export type ConsoleTracingHandle = {
  readonly enabled: boolean;
  /** True when `console-server` started and owns the process-wide NodeSDK. */
  readonly managed: boolean;
  readonly serviceName: string;
  readonly shutdown: () => Promise<void>;
};

type ManagedSdkState = {
  readonly handle: ServerTracingHandle;
  refCount: number;
};

let managedSdk: ManagedSdkState | undefined;

const DelegatingProviderSchema = z.object({
  getDelegate: z.custom<() => unknown>((value) => typeof value === "function"),
});

function hasExternalTracerProvider(): boolean {
  const provider: unknown = trace.getTracerProvider();
  const parsed = DelegatingProviderSchema.safeParse(provider);
  const target = parsed.success ? parsed.data.getDelegate() : provider;
  return (
    typeof target === "object" &&
    target !== null &&
    target.constructor.name !== "NoopTracerProvider"
  );
}

function buildTracingEnv(
  options: ConsoleTracingOptions,
): Readonly<Record<string, string | undefined>> {
  const baseEnv = options.env ?? Bun.env;
  if (options.endpoint === undefined && options.serviceName === undefined) {
    return baseEnv;
  }
  return {
    ...baseEnv,
    ...(options.endpoint === undefined
      ? {}
      : { OTEL_EXPORTER_OTLP_ENDPOINT: options.endpoint }),
    ...(options.serviceName === undefined
      ? {}
      : { OTEL_SERVICE_NAME: options.serviceName }),
  };
}

function resolveServiceName(
  defaultName: string,
  env: Readonly<Record<string, string | undefined>>,
): string {
  const configured = env["OTEL_SERVICE_NAME"]?.trim();
  return configured !== undefined && configured !== ""
    ? configured
    : defaultName;
}

function createReleaseHandle(
  state: ManagedSdkState,
  serviceName: string,
): ConsoleTracingHandle {
  let released = false;
  return {
    enabled: true,
    managed: true,
    serviceName,
    shutdown: async () => {
      if (released) return;
      released = true;
      state.refCount -= 1;
      if (state.refCount <= 0) {
        if (managedSdk === state) {
          managedSdk = undefined;
        }
        await state.handle.shutdown();
      }
    },
  };
}

/**
 * Auto-initialize OpenTelemetry `NodeSDK` for a console server whenever
 * `OTEL_EXPORTER_OTLP_ENDPOINT` (or `options.endpoint`) is set and tracing is
 * not disabled. Reference-counts multiple `createConsoleServer` instances in
 * one process and defers to any pre-existing app-level TracerProvider.
 */
export function initConsoleTracing(
  options: ConsoleTracingOptions & { readonly defaultServiceName: string },
  initSdk: typeof initServerTracing = initServerTracing,
): ConsoleTracingHandle {
  const env = buildTracingEnv(options);
  const serviceName = resolveServiceName(options.defaultServiceName, env);
  const envDisabled =
    env["TELEMETRY_ENABLED"]?.trim().toLowerCase() === "false";
  const endpoint = resolveOtlpEndpoint(env);

  const explicitDisable = options.enabled === false;
  if (envDisabled || explicitDisable || endpoint === undefined) {
    return {
      enabled: false,
      managed: false,
      serviceName,
      shutdown: () => Promise.resolve(),
    };
  }

  if (managedSdk !== undefined) {
    managedSdk.refCount += 1;
    return createReleaseHandle(managedSdk, managedSdk.handle.serviceName);
  }

  if (hasExternalTracerProvider()) {
    return {
      enabled: true,
      managed: false,
      serviceName,
      shutdown: () => Promise.resolve(),
    };
  }

  const handle = initSdk({ serviceName, env });
  if (!handle.enabled) {
    return {
      enabled: false,
      managed: false,
      serviceName: handle.serviceName,
      shutdown: handle.shutdown,
    };
  }

  const state: ManagedSdkState = { handle, refCount: 1 };
  managedSdk = state;
  return createReleaseHandle(state, handle.serviceName);
}
