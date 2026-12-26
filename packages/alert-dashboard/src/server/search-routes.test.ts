import {
  HubFederatedSearchResponseSchema,
  HubRailStatusResponseSchema,
} from "@shepherdjerred/console-client";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import { Hono } from "hono";
import { describe, expect, test, vi } from "vitest";

import {
  registerSearchRoutes,
  type SearchAlertPort,
  type SearchOpsPort,
} from "#server/search-routes";
import { AlertListResponseSchema } from "#shared/schema";
import { declaredRouteFor } from "#test-fixtures/console-routes";

function stubAlertService(): SearchAlertPort {
  return {
    listAlerts: () =>
      Promise.resolve(
        AlertListResponseSchema.parse({
          items: [
            {
              id: `alert_${"a".repeat(32)}`,
              fingerprint: "fp-1",
              alertname: "ScoutCrashLoop",
              namespace: "scout-prod",
              severity: "critical",
              summary: "Scout worker crash looping",
              lifecycleState: "open",
              suppressionState: "none",
              resolutionSource: null,
              openedAt: "2026-08-08T18:00:00Z",
              resolvedAt: null,
              lastSeenAt: "2026-08-08T18:05:00Z",
              generatorUrl: null,
              labels: { alertname: "ScoutCrashLoop", severity: "critical" },
              annotations: {},
            },
          ],
          nextCursor: null,
        }),
      ),
    openCounts: () => Promise.resolve({ open: 2, critical: 1, warning: 1 }),
  };
}

function stubOpsService(): SearchOpsPort {
  return {
    freshSnapshot: () =>
      Promise.resolve({
        fresh: {
          sections: [
            {
              signals: [
                {
                  source: "delivery",
                  severity: "warning",
                },
                {
                  source: "bugsink",
                  severity: "error",
                },
              ],
              metrics: [
                {
                  id: "tracker-triage-count",
                  source: "tracker",
                  value: 4,
                },
              ],
            },
          ],
        },
      }),
  };
}

function createMockUpstreamFetch(): (
  input: string | URL,
  init?: RequestInit,
) => Promise<Response> {
  return async (input, init) => {
    const url = String(input);
    if (url.includes("tracker.internal") && url.includes("search.query")) {
      return Response.json({
        result: {
          data: {
            items: [
              {
                identifier: "AI-42",
                title: "Scout latency regression",
                team: { key: "AI" },
                state: { name: "Triage" },
              },
            ],
            nextCursor: null,
            total: 1,
          },
        },
      });
    }
    if (url.includes("tracker.internal") && url.includes("forum.search")) {
      return Response.json({
        result: {
          data: {
            items: [
              {
                id: "fm-1",
                identifier: "FM-905",
                kind: "discussion",
                title: "Scout coordination",
                status: "open",
              },
            ],
          },
        },
      });
    }
    if (url.includes("errors.internal")) {
      expect(url).toContain(encodeURIComponent('"q":"scout"'));
      // Simulate a slow upstream that ignores AbortSignal to verify deadline racing.
      return new Promise<Response>((resolve) => {
        setTimeout(() => {
          resolve(new Response("too late", { status: 200 }));
        }, 5000);
      });
    }
    if (url.includes("delivery.internal")) {
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer delivery-reader-token");
      return Response.json({
        items: [
          {
            id: "deployment:dep_1",
            kind: "deployment",
            label: "scout-for-lol (prod)",
            detail: "succeeded · deploy",
            path: "/deployments/dep_1",
          },
        ],
      });
    }
    if (url.includes("agents.internal")) {
      return Response.json({
        result: {
          data: {
            query: "scout",
            hits: [
              {
                kind: "agent",
                id: "agent-1",
                title: "Scout CI Driver",
                subtitle: "codex · active",
                agentKey: "codex:scout-1",
                url: null,
              },
            ],
          },
        },
      });
    }
    if (url.includes("experiments.internal")) {
      const headers = new Headers(init?.headers);
      expect(headers.get("x-experiments-operator")).toBe("jerred");
      return Response.json({
        items: [
          { id: "exp-1", title: "Scout cache tuning", status: "running" },
        ],
      });
    }
    return new Response("not found", { status: 404 });
  };
}

describe("Hub federated search & rail-status routes", () => {
  test("enforces strict tailnet read-only CORS on GET and OPTIONS", async () => {
    const app = new Hono();
    registerSearchRoutes(app, {
      service: stubAlertService(),
      ops: stubOpsService(),
      internalRequest: () =>
        Promise.resolve(new Response(null, { status: 404 })),
    });

    const allowedPreflight = await app.request("/api/v1/search?q=scout", {
      method: "OPTIONS",
      headers: { Origin: APP_HOSTS.tracker },
    });
    expect(allowedPreflight.status).toBe(204);
    expect(allowedPreflight.headers.get("access-control-allow-origin")).toBe(
      APP_HOSTS.tracker,
    );
    expect(allowedPreflight.headers.get("access-control-allow-methods")).toBe(
      "GET, OPTIONS",
    );
    expect(
      allowedPreflight.headers.get("access-control-allow-credentials"),
    ).toBeNull();
    expect(allowedPreflight.headers.get("vary")).toContain("Origin");

    const blockedPreflight = await app.request("/api/v1/search?q=scout", {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example" },
    });
    expect(blockedPreflight.status).toBe(403);
    expect(
      blockedPreflight.headers.get("access-control-allow-origin"),
    ).toBeNull();
  });

  test("aggregates Services, Alerts, Tracker, Errors, and Delivery while recording timed-out degradedSources", async () => {
    const app = new Hono();
    registerSearchRoutes(app, {
      service: stubAlertService(),
      ops: stubOpsService(),
      internalRequest: () =>
        Promise.resolve(new Response(null, { status: 404 })),
      upstreams: {
        trackerInternalUrl: "http://tracker.internal:7351",
        errorsInternalUrl: "http://errors.internal:7370",
        deliveryInternalUrl: "http://delivery.internal:7360",
        deliveryReadToken: "delivery-reader-token",
        agentsInternalUrl: "http://agents.internal:7371",
        experimentsInternalUrl: "http://experiments.internal:7372",
        experimentsHubToken: "exp-hub-token",
        sourceTimeoutMs: 40,
        fetch: createMockUpstreamFetch(),
      },
      verifyOperator: () => Promise.resolve({ login: "jerred" }),
    });

    const response = await app.request("/api/v1/search?q=scout", {
      headers: { Origin: APP_HOSTS.delivery },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe(
      APP_HOSTS.delivery,
    );
    const body = HubFederatedSearchResponseSchema.parse(await response.json());
    expect(body.degradedSources).toEqual(["errors"]);
    expect(body.results.some((r) => r.category === "Services")).toBe(true);
    expect(body.results.some((r) => r.category === "Alerts")).toBe(true);
    expect(
      body.results.some(
        (r) =>
          r.category === "Tracker" &&
          r.href === `${APP_HOSTS.tracker}/issues/AI-42`,
      ),
    ).toBe(true);
    expect(
      body.results.some(
        (r) =>
          r.category === "Forum" &&
          r.href === `${APP_HOSTS.tracker}/forum/FM-905`,
      ),
    ).toBe(true);
    expect(
      body.results.some(
        (r) =>
          r.category === "Deployments" &&
          r.href === `${APP_HOSTS.delivery}/deployments/dep_1`,
      ),
    ).toBe(true);
    expect(
      body.results.some(
        (r) =>
          r.category === "Agents" &&
          r.href === `${APP_HOSTS.hub}/agents/codex%3Ascout-1`,
      ),
    ).toBe(true);
    expect(
      body.results.some(
        (r) =>
          r.category === "Experiments" &&
          r.href === `${APP_HOSTS.hub}/experiments/exp-1`,
      ),
    ).toBe(true);
  });

  test("keeps Tracker issue search results when forum.search fails (e.g. forum disabled)", async () => {
    const app = new Hono();
    registerSearchRoutes(app, {
      service: stubAlertService(),
      ops: stubOpsService(),
      internalRequest: () =>
        Promise.resolve(new Response(null, { status: 404 })),
      upstreams: {
        trackerInternalUrl: "http://tracker.internal:7351",
        fetch: (input) => {
          const url = String(input);
          if (url.includes("search.query")) {
            return Promise.resolve(
              Response.json({
                result: {
                  data: {
                    items: [
                      {
                        identifier: "SJ-7",
                        title: "Tracker issue still returned",
                        team: { key: "SJ" },
                      },
                    ],
                  },
                },
              }),
            );
          }
          return Promise.resolve(
            new Response("forum disabled", { status: 403 }),
          );
        },
      },
    });
    const res = await app.request("/api/v1/search?q=tracker&scope=tracker");
    expect(res.status).toBe(200);
    const body = HubFederatedSearchResponseSchema.parse(await res.json());
    expect(body.degradedSources).toEqual([]);
    expect(body.results.map((r) => r.id)).toEqual(["tracker:SJ-7"]);
    expect(await declaredRouteFor("tracker", body.results[0]?.href ?? "")).toBe(
      "/issues/$",
    );
  });

  test("returns rail-status payload with 30s cache headers matching HubRailStatusResponseSchema", async () => {
    const app = new Hono();
    registerSearchRoutes(app, {
      service: stubAlertService(),
      ops: stubOpsService(),
      now: () => "2026-08-08T18:10:00.000Z",
    });

    const response = await app.request("/api/v1/rail-status", {
      headers: { Origin: APP_HOSTS.flags },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, max-age=30");
    expect(response.headers.get("access-control-allow-origin")).toBe(
      APP_HOSTS.flags,
    );
    const body = HubRailStatusResponseSchema.parse(await response.json());
    expect(body.consoles["hub"]).toMatchObject({ tone: "error", count: 2 });
    expect(body.consoles["tracker"]).toMatchObject({
      tone: "warning",
      count: 4,
    });
    expect(body.consoles["delivery"]).toMatchObject({
      tone: "warning",
      count: 1,
    });
    expect(body.consoles["errors"]).toMatchObject({ tone: "error", count: 1 });
    expect(body.hiddenConsoles).toEqual([]);
  });
});

async function brokenHiddenConsoles(): Promise<string[]> {
  throw new Error("flags are down");
}

describe("Hub rail-status hidden consoles", () => {
  test("sends the hidden consoles, and keeps the status dots when they are broken", async () => {
    const warn = vi.spyOn(console, "error").mockReturnValue();
    let answer = Promise.resolve(["agents"]);
    const app = new Hono();
    registerSearchRoutes(app, {
      service: stubAlertService(),
      ops: stubOpsService(),
      hiddenConsoles: () => answer,
    });
    const response = await app.request("/api/v1/rail-status");
    const body = HubRailStatusResponseSchema.parse(await response.json());
    expect(body.hiddenConsoles).toEqual(["agents"]);

    for (const broken of [
      () => Promise.resolve(["not-a-console"]),
      brokenHiddenConsoles,
    ]) {
      warn.mockClear();
      answer = broken();
      const degraded = await app.request("/api/v1/rail-status");
      expect(degraded.status).toBe(200);
      const status = HubRailStatusResponseSchema.parse(await degraded.json());
      expect(status).not.toHaveProperty("hiddenConsoles");
      expect(status.consoles["hub"]).toMatchObject({ tone: "error" });
      expect(warn).toHaveBeenCalledOnce();
      expect(warn.mock.calls[0]?.[0]).toContain(
        "rail_status_hidden_consoles_failed",
      );
    }
    warn.mockRestore();
  });
});

describe("Hub federated search deadline and dispatch ordering", () => {
  test("bounds slow internal module search to the per-source deadline and aborts its signal", async () => {
    const app = new Hono();
    let securitySignal: AbortSignal | undefined;
    registerSearchRoutes(app, {
      service: stubAlertService(),
      ops: stubOpsService(),
      upstreams: { sourceTimeoutMs: 50 },
      internalRequest: (path, signal) => {
        if (path.startsWith("/api/security/trpc/listFindings")) {
          securitySignal = signal;
          return new Promise<Response>((resolve) => {
            const slow = setTimeout(() => {
              resolve(Response.json({ result: { data: [] } }));
            }, 10_000);
            signal.addEventListener(
              "abort",
              () => {
                clearTimeout(slow);
              },
              { once: true },
            );
          });
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      },
    });

    const started = performance.now();
    const response = await app.request("/api/v1/search?q=scout");
    const elapsedMs = performance.now() - started;

    expect(response.status).toBe(200);
    expect(elapsedMs).toBeLessThan(1000);
    expect(securitySignal?.aborted).toBe(true);
    const body = HubFederatedSearchResponseSchema.parse(await response.json());
    expect(body.degradedSources).toContain("security");
  });

  test("dispatches async upstreams before running local alert search in scope=all", async () => {
    const app = new Hono();
    const order: string[] = [];
    const baseAlerts = stubAlertService();
    registerSearchRoutes(app, {
      service: {
        openCounts: baseAlerts.openCounts,
        listAlerts: (input) => {
          order.push("alerts");
          return baseAlerts.listAlerts(input);
        },
      },
      ops: stubOpsService(),
      internalRequest: () =>
        Promise.resolve(new Response(null, { status: 404 })),
      upstreams: {
        deliveryInternalUrl: "http://delivery.internal:7360",
        deliveryReadToken: "delivery-reader-token",
        fetch: (input) => {
          order.push(String(input).includes("delivery") ? "delivery" : "other");
          return Promise.resolve(Response.json({ items: [] }));
        },
      },
    });

    const response = await app.request("/api/v1/search?q=scout");
    expect(response.status).toBe(200);
    expect(order.indexOf("delivery")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("alerts")).toBeGreaterThan(order.indexOf("delivery"));
  });
});
