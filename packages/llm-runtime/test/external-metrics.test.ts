import { describe, expect, test } from "vitest";
import {
  buildExternalMetricsPayload,
  DEFAULT_EXTERNAL_METRICS_URL,
  pushExternalLlmMetrics,
  resolveExternalMetricsUrl,
} from "#src/external-metrics.ts";
import type { RuntimeFetch } from "#src/types.ts";

const failingFetch: RuntimeFetch = () =>
  Promise.reject(new Error("connect ECONNREFUSED"));

function requestUrl(input: Parameters<RuntimeFetch>[0]): string {
  if (typeof input === "string") {
    return input;
  }
  return input instanceof URL ? input.href : input.url;
}

describe("resolveExternalMetricsUrl", () => {
  test("returns default tailnet URL outside Kubernetes and tests", () => {
    expect(resolveExternalMetricsUrl(undefined, {})).toBe(
      DEFAULT_EXTERNAL_METRICS_URL,
    );
  });

  test("disables pushing inside Kubernetes pods unless explicitly configured", () => {
    expect(
      resolveExternalMetricsUrl(undefined, {
        KUBERNETES_SERVICE_HOST: "10.96.0.1",
      }),
    ).toBeUndefined();
    expect(
      resolveExternalMetricsUrl(undefined, {
        KUBERNETES_SERVICE_HOST: "10.96.0.1",
        LLM_EXTERNAL_METRICS_URL: "http://custom:4319/v1/metrics",
      }),
    ).toBe("http://custom:4319/v1/metrics");
  });

  test("honors explicit empty string as disabled", () => {
    expect(resolveExternalMetricsUrl("", {})).toBeUndefined();
    expect(
      resolveExternalMetricsUrl(undefined, { LLM_EXTERNAL_METRICS_URL: "" }),
    ).toBeUndefined();
  });
});

describe("pushExternalLlmMetrics", () => {
  test("serializes cumulative llm_external_* cost and token sums", async () => {
    const captured: { url: string; body: unknown }[] = [];
    const mockFetch: RuntimeFetch = (input, init) => {
      const rawBody = typeof init?.body === "string" ? init.body : "{}";
      captured.push({
        url: requestUrl(input),
        body: JSON.parse(rawBody),
      });
      return Promise.resolve(new Response(null, { status: 200 }));
    };

    const rows = [
      {
        tool: "scout-data",
        workload: "scout.tips",
        provider: "anthropic",
        model: "claude-sonnet-5-5",
        serviceTier: "batch",
        costUsd: 12.34,
        inputTokens: 1000,
        outputTokens: 200,
        cacheReadTokens: 500,
        cacheWriteTokens: 100,
      },
    ];
    const ok = await pushExternalLlmMetrics(rows, {
      url: "http://otlp.test/v1/metrics",
      fetch: mockFetch,
      nowMs: 1_796_587_800_000,
      instanceId: "macbook",
    });

    expect(ok).toBe(true);
    expect(captured).toHaveLength(1);
    expect(captured[0]?.url).toBe("http://otlp.test/v1/metrics");
    const payload = buildExternalMetricsPayload(rows, {
      nowMs: 1_796_587_800_000,
      instanceId: "macbook",
    });
    expect(captured[0]?.body).toEqual(payload);
    expect(JSON.stringify(payload)).toContain("llm_external_cost_usd_total");
    expect(JSON.stringify(payload)).toContain("llm_external_tokens_total");
    expect(JSON.stringify(payload)).toContain('"aggregationTemporality":2');
  });

  test("fails open when the receiver is unreachable", async () => {
    const ok = await pushExternalLlmMetrics(
      [
        {
          tool: "scout-data",
          workload: "scout.tips",
          provider: "anthropic",
          model: "claude-sonnet-5-5",
          serviceTier: "batch",
          costUsd: 1,
          inputTokens: 10,
          outputTokens: 5,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
      ],
      { url: "http://otlp.test/v1/metrics", fetch: failingFetch },
    );
    expect(ok).toBe(false);
  });
});
