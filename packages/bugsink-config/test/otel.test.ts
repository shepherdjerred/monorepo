import { describe, expect, test } from "vitest";
import {
  initServerTracing,
  resolveOtlpEndpoint,
} from "@shepherdjerred/bugsink-config/otel";

describe("server OTel tracing helper", () => {
  test("resolveOtlpEndpoint prefers OTEL_EXPORTER_OTLP_ENDPOINT over OTLP_ENDPOINT", () => {
    expect(
      resolveOtlpEndpoint({
        OTEL_EXPORTER_OTLP_ENDPOINT: "http://alloy:4318",
        OTLP_ENDPOINT: "http://legacy:4318",
      }),
    ).toBe("http://alloy:4318");
    expect(
      resolveOtlpEndpoint({
        OTEL_EXPORTER_OTLP_ENDPOINT: "",
        OTLP_ENDPOINT: "http://legacy:4318",
      }),
    ).toBe("http://legacy:4318");
    expect(resolveOtlpEndpoint({})).toBeUndefined();
  });

  test("returns disabled handle when endpoint is absent or TELEMETRY_ENABLED=false", async () => {
    const disabled = initServerTracing({ serviceName: "test-svc", env: {} });
    expect(disabled.enabled).toBe(false);
    expect(disabled.serviceName).toBe("test-svc");
    await disabled.shutdown();

    const optedOut = initServerTracing({
      serviceName: "test-svc",
      env: {
        OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318",
        TELEMETRY_ENABLED: "false",
      },
    });
    expect(optedOut.enabled).toBe(false);
    await optedOut.shutdown();
  });

  test("starts and shuts down NodeSDK when endpoint is configured", async () => {
    const handle = initServerTracing({
      serviceName: "test-svc",
      env: {
        OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:4318",
        OTEL_SERVICE_NAME: "override-svc",
      },
    });
    expect(handle.enabled).toBe(true);
    expect(handle.serviceName).toBe("override-svc");
    await handle.shutdown();
  });
});
