import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";
import { describe, expect, test, vi } from "vitest";
import {
  initOtelTracing,
  normalizeOtlpTraceUrl,
  resolveOtlpEndpoint,
  type OtelSdkFactory,
} from "../src/index.ts";

describe("normalizeOtlpTraceUrl", () => {
  test("appends /v1/traces and strips trailing slashes", () => {
    expect(normalizeOtlpTraceUrl("http://alloy:4318")).toBe(
      "http://alloy:4318/v1/traces",
    );
    expect(normalizeOtlpTraceUrl("http://alloy:4318///")).toBe(
      "http://alloy:4318/v1/traces",
    );
    expect(normalizeOtlpTraceUrl("  http://alloy:4318/  ")).toBe(
      "http://alloy:4318/v1/traces",
    );
  });

  test("preserves endpoints that already include /v1/traces", () => {
    expect(normalizeOtlpTraceUrl("http://alloy:4318/v1/traces")).toBe(
      "http://alloy:4318/v1/traces",
    );
    expect(normalizeOtlpTraceUrl("http://alloy:4318/v1/traces/")).toBe(
      "http://alloy:4318/v1/traces",
    );
  });
});

describe("resolveOtlpEndpoint", () => {
  test("prefers OTEL_EXPORTER_OTLP_ENDPOINT over legacy OTLP_ENDPOINT", () => {
    expect(
      resolveOtlpEndpoint({
        OTEL_EXPORTER_OTLP_ENDPOINT: "http://alloy:4318",
        OTLP_ENDPOINT: "http://legacy:4318",
      }),
    ).toBe("http://alloy:4318");
    expect(
      resolveOtlpEndpoint({
        OTEL_EXPORTER_OTLP_ENDPOINT: "   ",
        OTLP_ENDPOINT: "http://legacy:4318",
      }),
    ).toBe("http://legacy:4318");
    expect(resolveOtlpEndpoint({})).toBeUndefined();
  });
});

describe("initOtelTracing", () => {
  test("returns disabled handle when endpoint is absent or blank", async () => {
    const createSdk = vi.fn<OtelSdkFactory>();

    const missing = initOtelTracing({ serviceName: "finance" }, createSdk);
    expect(missing.enabled).toBe(false);
    expect(missing.serviceName).toBe("finance");
    expect(missing.traceUrl).toBeUndefined();
    await missing.shutdown();

    const blank = initOtelTracing(
      { serviceName: "finance", endpoint: "   " },
      createSdk,
    );
    expect(blank.enabled).toBe(false);
    await blank.shutdown();

    expect(createSdk).not.toHaveBeenCalled();
  });

  test("returns disabled handle when enabled is false or TELEMETRY_ENABLED is false", async () => {
    const createSdk = vi.fn<OtelSdkFactory>();

    const explicitOff = initOtelTracing(
      {
        serviceName: "golink",
        enabled: false,
        endpoint: "http://127.0.0.1:4318",
      },
      createSdk,
    );
    expect(explicitOff.enabled).toBe(false);
    await explicitOff.shutdown();

    const envOff = initOtelTracing(
      {
        serviceName: "golink",
        env: {
          OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318",
          TELEMETRY_ENABLED: "false",
        },
      },
      createSdk,
    );
    expect(envOff.enabled).toBe(false);
    await envOff.shutdown();

    expect(createSdk).not.toHaveBeenCalled();
  });

  test("merges resource attributes, applies OTEL_SERVICE_NAME override, and shuts down idempotently", async () => {
    const start = vi.fn();
    const shutdown = vi.fn(() => Promise.resolve());
    const createSdk = vi.fn<OtelSdkFactory>(() => ({ start, shutdown }));

    const handle = initOtelTracing(
      {
        serviceName: "finance",
        resourceAttributes: {
          "deployment.environment": "production",
          "service.version": "1.2.3",
        },
        env: {
          OTEL_EXPORTER_OTLP_ENDPOINT: "http://alloy:4318/",
          OTEL_SERVICE_NAME: "finance-prod",
        },
        exportTimeoutMillis: 2500,
      },
      createSdk,
    );

    expect(handle.enabled).toBe(true);
    expect(handle.serviceName).toBe("finance-prod");
    expect(handle.traceUrl).toBe("http://alloy:4318/v1/traces");
    expect(handle.resourceAttributes).toEqual({
      "deployment.environment": "production",
      "service.version": "1.2.3",
      [ATTR_SERVICE_NAME]: "finance-prod",
    });
    expect(createSdk).toHaveBeenCalledWith({
      serviceName: "finance-prod",
      traceUrl: "http://alloy:4318/v1/traces",
      resourceAttributes: {
        "deployment.environment": "production",
        "service.version": "1.2.3",
        [ATTR_SERVICE_NAME]: "finance-prod",
      },
      exportTimeoutMillis: 2500,
    });
    expect(start).toHaveBeenCalledTimes(1);

    await Promise.all([handle.shutdown(), handle.shutdown()]);
    expect(shutdown).toHaveBeenCalledTimes(1);
  });

  test("starts and shuts down real NodeSDK cleanly when endpoint is configured", async () => {
    const handle = initOtelTracing({
      serviceName: "otel-ts-test",
      endpoint: "http://127.0.0.1:4318",
      resourceAttributes: { "service.version": "test" },
    });

    expect(handle.enabled).toBe(true);
    expect(handle.serviceName).toBe("otel-ts-test");
    expect(handle.traceUrl).toBe("http://127.0.0.1:4318/v1/traces");
    expect(handle.resourceAttributes).toEqual({
      "service.version": "test",
      [ATTR_SERVICE_NAME]: "otel-ts-test",
    });
    await handle.shutdown();
  });
});
