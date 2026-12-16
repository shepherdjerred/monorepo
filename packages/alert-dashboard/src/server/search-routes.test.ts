import {
  HubFederatedSearchResponseSchema,
  HubRailStatusResponseSchema,
} from "@shepherdjerred/console-client";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import { Hono } from "hono";
import { describe, expect, test } from "vitest";

import {
  registerSearchRoutes,
  type SearchAlertPort,
  type SearchOpsPort,
} from "#server/search-routes";
import { AlertListResponseSchema, SummarySchema } from "#shared/schema";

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
    summary: () =>
      Promise.resolve(
        SummarySchema.parse({
          open: 2,
          resolved: 5,
          critical: 1,
          warning: 1,
          info: 0,
          silenced: 0,
          inhibited: 0,
          unprocessed: 0,
          lastReconciledAt: "2026-08-08T18:05:00Z",
        }),
      ),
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
        sourceTimeoutMs: 40,
        fetch: async (input, init) => {
          const url = String(input);
          if (
            url.includes("tracker.internal") &&
            url.includes("search.query")
          ) {
            return Response.json({
              result: {
                data: [
                  {
                    identifier: "AI-42",
                    title: "Scout latency regression",
                    team: { key: "AI" },
                    state: { name: "Triage" },
                  },
                ],
              },
            });
          }
          if (
            url.includes("tracker.internal") &&
            url.includes("forum.search")
          ) {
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
            // Simulate a slow upstream that exceeds the 40ms timeout.
            return new Promise<Response>((_resolve, reject) => {
              init?.signal?.addEventListener("abort", () => {
                reject(new DOMException("Aborted", "AbortError"));
              });
            });
          }
          if (url.includes("delivery.internal")) {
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
          return new Response("not found", { status: 404 });
        },
      },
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
          r.href === `${APP_HOSTS.tracker}/AI/issues/AI-42`,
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
  });
});
