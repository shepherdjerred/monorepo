import { Temporal } from "@js-temporal/polyfill";
import { UpstreamError } from "@shepherdjerred/ops-clients/http.ts";
import { Hono } from "hono";
import { describe, expect, test } from "vitest";
import { z } from "zod";

import { registerInvestigateRoutes } from "#server/investigate-routes";
import { toContractDate } from "#shared/time";

const MetricsBodySchema = z.object({
  series: z.array(z.object({ name: z.string() })),
  grafanaExploreUrl: z.string(),
});
const LogsBodySchema = z.object({
  entries: z.array(z.object({ severity: z.string(), message: z.string() })),
  grafanaExploreUrl: z.string(),
});
const TracesBodySchema = z.object({
  traces: z.array(z.object({ traceId: z.string() })),
  grafanaExploreUrl: z.string(),
});
const DetailBodySchema = z.object({
  spans: z.array(z.object({ spanId: z.string(), status: z.string() })),
});

describe("Interactive observability investigation routes (/api/v1/investigate/*)", () => {
  test("enforces operator verification and 30-day max range bound", async () => {
    const app = new Hono();
    registerInvestigateRoutes(app, {
      verifyOperator: (request) =>
        request.headers.get("x-test-ok") === "1"
          ? Promise.resolve({ login: "jerred" })
          : Promise.resolve({ status: 403, error: "operator required" }),
      series: {
        range: () => Promise.resolve([]),
        scalar: () => Promise.resolve(null),
      },
      nowMs: () => 1_700_000_000_000,
    });

    const denied = await app.request("/api/v1/investigate/metrics?query=up");
    expect(denied.status).toBe(403);

    const tooWide = await app.request(
      `/api/v1/investigate/metrics?query=up&fromMs=0&toMs=${String(31 * 24 * 60 * 60 * 1000)}`,
      { headers: { "x-test-ok": "1" } },
    );
    expect(tooWide.status).toBe(400);

    const unconfigured = new Hono();
    registerInvestigateRoutes(unconfigured, {
      series: {
        range: () => Promise.resolve([]),
        scalar: () => Promise.resolve(null),
      },
    });
    const deniedUnconfigured = await unconfigured.request(
      "/api/v1/investigate/metrics?query=up",
    );
    expect(deniedUnconfigured.status).toBe(503);
  });

  test("queries metrics, logs (via Grafana proxy), and general non-LLM traces with range-preserving Grafana Explore URLs", async () => {
    const fromMs = 1_700_000_000_000;
    const toMs = 1_700_003_600_000;
    const app = new Hono();

    registerInvestigateRoutes(app, {
      verifyOperator: () => Promise.resolve({ login: "jerred" }),
      series: {
        range: (req) => {
          expect(req.promql).toContain("container_cpu_usage_seconds_total");
          expect(req.stepSeconds).toBeGreaterThanOrEqual(15);
          return Promise.resolve([
            {
              metric: { pod: "hub-0" },
              points: [
                [fromMs / 1000, 0.12],
                [toMs / 1000, 0.24],
              ],
            },
          ]);
        },
        scalar: () => Promise.resolve(null),
      },
      loki: {
        queryLokiRange: () =>
          Promise.resolve({
            status: "success",
            data: {
              resultType: "streams",
              result: [
                {
                  stream: { namespace: "hub", detected_level: "error" },
                  values: [
                    [
                      `${String(fromMs + 1000)}000000`,
                      '{"level":"error","message":"Upstream timeout"}',
                    ],
                  ],
                },
              ],
            },
          }),
      },
      tempo: {
        search: (req) => {
          expect(req.query).toBe(
            '{ resource.service.name = "alert-dashboard" && status = error }',
          );
          return Promise.resolve({
            truncated: false,
            traces: [
              {
                traceId: "abcdef0123456789abcdef0123456789",
                rootServiceName: "alert-dashboard",
                rootTraceName: "GET /api/v1/search",
                startedAt: toContractDate(
                  Temporal.Instant.fromEpochMilliseconds(fromMs + 2000),
                ),
                durationMs: 145,
                spanCount: 3,
                errorCount: 1,
              },
            ],
          });
        },
        getTrace: (traceId) =>
          Promise.resolve({
            traceId,
            spans: [
              {
                traceId,
                spanId: "span-root",
                parentSpanId: null,
                name: "GET /api/v1/search",
                startTimeUnixNano: `${String(fromMs + 2000)}000000`,
                endTimeUnixNano: `${String(fromMs + 2145)}000000`,
                status: "error",
                statusMessage: "upstream 503",
                serviceName: "alert-dashboard",
                scopeName: "http",
                attributes: { "http.status_code": 503 },
                resourceAttributes: { "service.name": "alert-dashboard" },
                events: [],
              },
            ],
          }),
      },
    });

    const metricsRes = await app.request(
      `/api/v1/investigate/metrics?preset=cpu&namespace=hub&fromMs=${String(fromMs)}&toMs=${String(toMs)}`,
    );
    expect(metricsRes.status).toBe(200);
    const metricsBody = MetricsBodySchema.parse(await metricsRes.json());
    expect(metricsBody.series[0]?.name).toBe('pod="hub-0"');
    expect(metricsBody.grafanaExploreUrl).toContain(String(fromMs));
    expect(metricsBody.grafanaExploreUrl).toContain(String(toMs));

    const logsRes = await app.request(
      `/api/v1/investigate/logs?namespace=hub&fromMs=${String(fromMs)}&toMs=${String(toMs)}`,
    );
    expect(logsRes.status).toBe(200);
    const logsBody = LogsBodySchema.parse(await logsRes.json());
    expect(logsBody.entries[0]).toMatchObject({
      severity: "error",
      message: "Upstream timeout",
    });
    expect(logsBody.grafanaExploreUrl).toContain(String(fromMs));

    const tracesRes = await app.request(
      `/api/v1/investigate/traces?service=alert-dashboard&status=error&fromMs=${String(fromMs)}&toMs=${String(toMs)}`,
    );
    expect(tracesRes.status).toBe(200);
    const tracesBody = TracesBodySchema.parse(await tracesRes.json());
    expect(tracesBody.traces[0]?.traceId).toBe(
      "abcdef0123456789abcdef0123456789",
    );
    expect(tracesBody.grafanaExploreUrl).toContain(String(fromMs));

    const detailRes = await app.request(
      "/api/v1/investigate/traces/abcdef0123456789abcdef0123456789",
    );
    expect(detailRes.status).toBe(200);
    const detailBody = DetailBodySchema.parse(await detailRes.json());
    expect(detailBody.spans[0]).toMatchObject({
      spanId: "span-root",
      status: "error",
    });
  });

  test("preserves search filter with custom LogQL and status/duration filters with custom TraceQL", async () => {
    let seenLogQuery = "";
    let seenTraceQuery = "";
    const app = new Hono();
    registerInvestigateRoutes(app, {
      verifyOperator: () => Promise.resolve({ login: "jerred" }),
      loki: {
        queryLokiRange: (req) => {
          seenLogQuery = req.query;
          return Promise.resolve({
            status: "success",
            data: { resultType: "streams", result: [] },
          });
        },
      },
      tempo: {
        search: (req) => {
          seenTraceQuery = req.query;
          return Promise.resolve({ truncated: false, traces: [] });
        },
        getTrace: () => Promise.resolve(null),
      },
    });

    const logRes = await app.request(
      `/api/v1/investigate/logs?query=${encodeURIComponent('{namespace="hub"}')}&search=timeout`,
    );
    expect(logRes.status).toBe(200);
    expect(seenLogQuery).toBe('{namespace="hub"} |= "timeout"');

    const traceRes = await app.request(
      `/api/v1/investigate/traces?query=${encodeURIComponent('{ resource.service.name = "hub" }')}&status=error&minDurationMs=250`,
    );
    expect(traceRes.status).toBe(200);
    expect(seenTraceQuery).toBe(
      '{ resource.service.name = "hub" } && { status = error && duration >= 250ms }',
    );
  });
});

describe("Interactive observability Tempo error mapping and cancellation", () => {
  test("forwards request signal to Tempo and maps TimeoutError/UpstreamError to 502 and AbortError to 499 without leaking 500", async () => {
    let searchSignal: AbortSignal | undefined;
    let traceSignal: AbortSignal | undefined;
    let searchError: Error | null = null;
    let traceError: Error | null = null;
    let leakedErrors = 0;

    const app = new Hono();
    app.onError((_error, context) => {
      leakedErrors += 1;
      return context.json({ error: "Internal server error" }, 500);
    });
    registerInvestigateRoutes(app, {
      verifyOperator: () => Promise.resolve({ login: "jerred" }),
      tempo: {
        search: (req) => {
          searchSignal = req.signal;
          if (searchError !== null) return Promise.reject(searchError);
          return Promise.resolve({ truncated: false, traces: [] });
        },
        getTrace: (_traceId, signal) => {
          traceSignal = signal;
          if (traceError !== null) return Promise.reject(traceError);
          return Promise.resolve(null);
        },
      },
    });

    const okController = new AbortController();
    const okSearch = await app.request("/api/v1/investigate/traces", {
      signal: okController.signal,
    });
    expect(okSearch.status).toBe(200);
    expect(searchSignal).toBeDefined();

    const okTrace = await app.request(
      "/api/v1/investigate/traces/abcdef0123456789abcdef0123456789",
      { signal: okController.signal },
    );
    expect(okTrace.status).toBe(404);
    expect(traceSignal).toBeDefined();

    // Tempo TimeoutError -> 502
    searchError = new DOMException("The operation timed out", "TimeoutError");
    const searchTimeout = await app.request("/api/v1/investigate/traces");
    expect(searchTimeout.status).toBe(502);
    expect(await searchTimeout.json()).toEqual({
      error: "Tempo request timed out",
    });

    traceError = new DOMException("The operation timed out", "TimeoutError");
    const traceTimeout = await app.request(
      "/api/v1/investigate/traces/abcdef0123456789abcdef0123456789",
    );
    expect(traceTimeout.status).toBe(502);
    expect(await traceTimeout.json()).toEqual({
      error: "Tempo request timed out",
    });

    // Tempo UpstreamError -> 502
    searchError = new UpstreamError("tempo", "HTTP 503", 503);
    const searchUpstream = await app.request("/api/v1/investigate/traces");
    expect(searchUpstream.status).toBe(502);
    expect(await searchUpstream.json()).toEqual({
      error: "Tempo is currently unavailable",
    });

    traceError = new UpstreamError("tempo", "HTTP 502", 502);
    const traceUpstream = await app.request(
      "/api/v1/investigate/traces/abcdef0123456789abcdef0123456789",
    );
    expect(traceUpstream.status).toBe(502);
    expect(await traceUpstream.json()).toEqual({
      error: "Tempo is currently unavailable",
    });

    // Client AbortError -> 499
    searchError = new DOMException("Aborted", "AbortError");
    const searchAborted = await app.request("/api/v1/investigate/traces");
    expect(searchAborted.status).toBe(499);
    expect(await searchAborted.json()).toEqual({
      error: "Trace request cancelled",
    });

    traceError = new DOMException("Aborted", "AbortError");
    const traceAborted = await app.request(
      "/api/v1/investigate/traces/abcdef0123456789abcdef0123456789",
    );
    expect(traceAborted.status).toBe(499);
    expect(await traceAborted.json()).toEqual({
      error: "Trace request cancelled",
    });

    expect(leakedErrors).toBe(0);
  });
});
