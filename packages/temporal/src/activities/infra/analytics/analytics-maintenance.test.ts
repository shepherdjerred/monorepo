import { ApplicationFailure } from "@temporalio/common";
import { describe, expect, test } from "vitest";
import type { AnalyticsFetch } from "./analytics-http.ts";
import {
  DEFAULT_ANALYTICS_MAINTENANCE_REQUEST,
  runAnalyticsMaintenanceWithDeps,
} from "./analytics-maintenance.ts";

const FIXED_NOW = new Date("2026-12-05T08:30:00.000Z");

const MAINTENANCE_ENV: Record<string, string> = {
  ANALYTICS_URL: "http://analytics.local:7460",
  ANALYTICS_INTERNAL_TOKEN: "maint-secret-token",
};

function resolveRequestUrl(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

const unauthorizedFetch: AnalyticsFetch = () =>
  Promise.resolve(
    new Response("unauthorized maint-secret-token", { status: 401 }),
  );

const unavailableFetch: AnalyticsFetch = () =>
  Promise.resolve(new Response("temporarily unavailable", { status: 503 }));

async function captureMaintenanceFailure(
  fetchImpl: AnalyticsFetch,
): Promise<unknown> {
  try {
    await runAnalyticsMaintenanceWithDeps({
      env: MAINTENANCE_ENV,
      fetchImpl,
      now: () => FIXED_NOW,
    });
  } catch (error: unknown) {
    return error;
  }
  return undefined;
}

describe("runAnalyticsMaintenanceWithDeps", () => {
  test("returns skipped cleanly when ANALYTICS_URL or ANALYTICS_INTERNAL_TOKEN is unset", async () => {
    let fetchCalls = 0;
    const fetchImpl: AnalyticsFetch = () => {
      fetchCalls += 1;
      return Promise.resolve(Response.json({}));
    };

    const result = await runAnalyticsMaintenanceWithDeps({
      env: {},
      fetchImpl,
      now: () => FIXED_NOW,
    });

    expect(fetchCalls).toBe(0);
    expect(result).toEqual({
      status: "skipped",
      reason: "unconfigured",
      missingEnv: ["ANALYTICS_URL", "ANALYTICS_INTERNAL_TOKEN"],
    });
  });

  test("posts bearer-authenticated maintenance payload with 4 months ahead, 24 months retention, and 3 rollup days", async () => {
    let observedUrl = "";
    let observedAuth: string | null = null;
    let observedBody: unknown;

    const fetchImpl: AnalyticsFetch = (input, init) => {
      observedUrl = resolveRequestUrl(input);
      observedAuth = new Headers(init?.headers).get("Authorization");
      observedBody = JSON.parse(
        typeof init?.body === "string" ? init.body : "{}",
      );
      return Promise.resolve(
        Response.json({
          partitionsCreated: 2,
          partitionsDropped: ["events_2024_11"],
          rollupsRefreshed: 3,
        }),
      );
    };

    const result = await runAnalyticsMaintenanceWithDeps({
      env: {
        ANALYTICS_URL: "http://analytics.analytics.svc.cluster.local:7460/",
        ANALYTICS_INTERNAL_TOKEN: "maint-secret-token",
      },
      fetchImpl,
      now: () => FIXED_NOW,
    });

    expect(observedUrl).toBe(
      "http://analytics.analytics.svc.cluster.local:7460/api/v1/internal/maintenance",
    );
    expect(observedAuth).toBe("Bearer maint-secret-token");
    expect(observedBody).toEqual(DEFAULT_ANALYTICS_MAINTENANCE_REQUEST);
    expect(observedBody).toEqual({
      monthsAhead: 4,
      retentionMonths: 24,
      rollupDays: 3,
    });
    expect(result).toEqual({
      status: "completed",
      partitionsCreated: 2,
      partitionsDropped: ["events_2024_11"],
      rollupsRefreshed: 3,
    });
  });

  test("throws non-retryable ApplicationFailure on 401 and redacts bearer token", async () => {
    const caught = await captureMaintenanceFailure(unauthorizedFetch);

    expect(caught).toBeInstanceOf(ApplicationFailure);
    if (caught instanceof ApplicationFailure) {
      expect(caught.nonRetryable).toBe(true);
      expect(caught.type).toBe("AnalyticsAuthError");
      expect(caught.message).not.toContain("maint-secret-token");
      expect(caught.message).toContain("<redacted>");
    }
  });

  test("throws retryable Error on 503", async () => {
    const caught = await captureMaintenanceFailure(unavailableFetch);

    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(ApplicationFailure);
  });
});
