import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ChangeQueue } from "./change-queue.ts";
import { internalApp } from "./internal.ts";
import {
  classifyMetricRoute,
  createStormAccountMetrics,
  metricsApp,
} from "./metrics.ts";
import { publicApp } from "./public.ts";
import { AccountStore } from "./store.ts";
import { noCodes } from "./test-world.ts";

const ORIGIN = "http://localhost:7424";
const INTERNAL_TOKEN = "fake-test-token-used-only-in-metrics-tests";
const HMAC_KEY = Buffer.alloc(32, 7);
const PLAYER_UUID = "11111111-1111-4111-8111-111111111111";
const CHANGE_UUID = "22222222-2222-4222-8222-222222222222";

async function status(request: Response | Promise<Response>): Promise<number> {
  const response = await request;
  return response.status;
}

describe("Storm Account metrics", () => {
  let store: AccountStore;

  beforeEach(() => {
    store = new AccountStore(":memory:");
  });

  afterEach(() => {
    store.close();
  });

  test("classifies known, parameterized, and unknown routes with bounded cardinality", () => {
    expect(classifyMetricRoute("/")).toBe("/");
    expect(classifyMetricRoute("/healthz")).toBe("/healthz");
    expect(classifyMetricRoute("/login")).toBe("/login");
    expect(classifyMetricRoute("/logout")).toBe("/logout");
    expect(classifyMetricRoute("/settings")).toBe("/settings");
    expect(classifyMetricRoute("/api/trpc/session")).toBe("/api/trpc/session");
    expect(classifyMetricRoute("/api/trpc/settings")).toBe(
      "/api/trpc/settings",
    );
    expect(classifyMetricRoute("/api/trpc/change")).toBe("/api/trpc/change");
    expect(classifyMetricRoute("/internal/v1/changes")).toBe(
      "/internal/v1/changes",
    );

    expect(classifyMetricRoute("/assets/main-abc123.js")).toBe("/assets/:name");
    expect(
      classifyMetricRoute(`/internal/v1/players/${PLAYER_UUID}/settings`),
    ).toBe("/internal/v1/players/:uuid/settings");
    expect(classifyMetricRoute(`/internal/v1/changes/${CHANGE_UUID}/ack`)).toBe(
      "/internal/v1/changes/:id/ack",
    );

    expect(classifyMetricRoute("/api/trpc/nonexistent")).toBe(
      "/api/trpc/:unknown",
    );
    expect(classifyMetricRoute("/api/other/123")).toBe("/api/:unknown");
    expect(classifyMetricRoute("/internal/v2/other")).toBe(
      "/internal/:unknown",
    );
    expect(classifyMetricRoute("/wp-login.php")).toBe("/:unknown");
    expect(classifyMetricRoute("/random/unmatched/path")).toBe("/:unknown");
  });

  test("serves Prometheus exposition on the dedicated metrics listener and hides /metrics on public and internal listeners", async () => {
    const metrics = createStormAccountMetrics();
    const queue = new ChangeQueue(store);
    const web = publicApp({
      queue,
      codes: noCodes(store),
      loginKey: HMAC_KEY,
      origin: ORIGIN,
      clientRoot: "/missing-test-client",
      enabled: async () => true,
      redesigned: async () => false,
      connections: { enabled: async () => false, discord: null },
      metrics,
    });
    const internal = internalApp(
      queue,
      INTERNAL_TOKEN,
      noCodes(store),
      metrics,
    );
    const metricsEndpoint = metricsApp(metrics);

    expect(await status(metricsEndpoint.request("/healthz"))).toBe(200);
    expect(await status(metricsEndpoint.request("/settings"))).toBe(404);

    // `/metrics` must not be exposed on the public or internal listeners.
    expect(await status(web.request("/metrics"))).toBe(404);
    expect(await status(internal.request("/metrics"))).toBe(404);

    // Exercise public and internal routes (including parameterized and unknown paths).
    expect(await status(web.request("/healthz"))).toBe(200);
    expect(await status(web.request("/assets/secret-hash-123.js"))).toBe(404);
    expect(await status(web.request("/arbitrary-scan-path"))).toBe(404);
    expect(
      await status(
        internal.request(`/internal/v1/players/${PLAYER_UUID}/settings`, {
          method: "PUT",
        }),
      ),
    ).toBe(401);
    expect(
      await status(
        internal.request("/internal/v1/changes", {
          headers: { authorization: `Bearer ${INTERNAL_TOKEN}` },
        }),
      ),
    ).toBe(200);

    const metricsRes = await metricsEndpoint.request("/metrics");
    expect(metricsRes.status).toBe(200);
    expect(metricsRes.headers.get("Content-Type")).toBe(
      metrics.register.contentType,
    );
    expect(metricsRes.headers.get("Cache-Control")).toBe("no-store");

    const body = await metricsRes.text();
    // Default process metrics from collectDefaultMetrics.
    expect(body).toContain("storm_account_process_cpu_");
    expect(body).toContain('service="storm-account"');

    // HTTP request counter & histogram for public and internal listeners.
    expect(body).toContain("# TYPE storm_account_http_requests_total counter");
    expect(body).toContain(
      "# TYPE storm_account_http_request_duration_seconds histogram",
    );
    expect(body).toContain(
      'storm_account_http_requests_total{listener="public",method="GET",route="/healthz",status="200",service="storm-account"} 1',
    );
    expect(body).toContain(
      'storm_account_http_requests_total{listener="public",method="GET",route="/assets/:name",status="404",service="storm-account"} 1',
    );
    expect(body).toContain(
      'storm_account_http_requests_total{listener="public",method="GET",route="/:unknown",status="404",service="storm-account"} 1',
    );
    expect(body).toContain(
      'storm_account_http_requests_total{listener="internal",method="PUT",route="/internal/v1/players/:uuid/settings",status="401",service="storm-account"} 1',
    );
    expect(body).toContain(
      'storm_account_http_requests_total{listener="internal",method="GET",route="/internal/v1/changes",status="200",service="storm-account"} 1',
    );
    expect(body).toContain(
      'storm_account_http_request_duration_seconds_count{service="storm-account",listener="public",method="GET",route="/healthz"} 1',
    );

    // High-cardinality path segments must never appear in label values.
    expect(body).not.toContain(PLAYER_UUID);
    expect(body).not.toContain("secret-hash-123.js");
    expect(body).not.toContain("arbitrary-scan-path");
  });
});
