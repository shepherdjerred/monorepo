import { ApplicationFailure } from "@temporalio/common";
import { describe, expect, test } from "vitest";
import { PinterestSyncPayloadSchema } from "@shepherdjerred/analytics/shared/ingest-contract.ts";
import type { AnalyticsFetch } from "./analytics-http.ts";
import { syncAnalyticsPinterestWithDeps } from "./analytics-pinterest-sync.ts";
import { DEFAULT_PINTEREST_AD_ACCOUNT_ID } from "./pinterest-client.ts";

const FIXED_NOW = new Date("2026-12-05T09:00:00.000Z");

const FULL_ENV: Record<string, string> = {
  ANALYTICS_URL: "http://analytics.analytics.svc.cluster.local:7460/",
  ANALYTICS_INTERNAL_TOKEN: "analytics-secret-token",
  PINTEREST_CLIENT_ID: "pin-client-id",
  PINTEREST_CLIENT_SECRET: "pin-client-secret",
};

function resolveRequestUrl(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

const oauthUnauthorizedFetch: AnalyticsFetch = () =>
  Promise.resolve(
    new Response("invalid credentials pin-client-secret", { status: 401 }),
  );

const apiForbiddenFetch: AnalyticsFetch = (input) => {
  const url = resolveRequestUrl(input);
  return Promise.resolve(
    url.endsWith("/oauth/token")
      ? Response.json({ access_token: "pin-access-123" })
      : new Response("forbidden scope", { status: 403 }),
  );
};

const transientFailureFetch: AnalyticsFetch = () =>
  Promise.resolve(new Response("upstream unavailable", { status: 503 }));

async function captureSyncFailure(fetchImpl: AnalyticsFetch): Promise<unknown> {
  try {
    await syncAnalyticsPinterestWithDeps({
      env: FULL_ENV,
      fetchImpl,
      now: () => FIXED_NOW,
    });
  } catch (error: unknown) {
    return error;
  }
  return undefined;
}

test("returns skipped cleanly when configuration env vars are missing", async () => {
  let fetchCalls = 0;
  const fetchImpl: AnalyticsFetch = () => {
    fetchCalls += 1;
    return Promise.resolve(Response.json({}));
  };

  const result = await syncAnalyticsPinterestWithDeps({
    env: { ANALYTICS_URL: "http://analytics.local:7460" },
    fetchImpl,
    now: () => FIXED_NOW,
  });

  expect(fetchCalls).toBe(0);
  expect(result).toEqual({
    status: "skipped",
    reason: "unconfigured",
    missingEnv: [
      "ANALYTICS_INTERNAL_TOKEN",
      "PINTEREST_CLIENT_ID",
      "PINTEREST_CLIENT_SECRET",
    ],
  });
});

describe("syncAnalyticsPinterestWithDeps", () => {
  test("uses client credentials, fetches paged entities and 30d daily analytics, and upserts to Analytics", async () => {
    const observedUrls: string[] = [];
    let postedPayload: unknown;

    const fetchImpl: AnalyticsFetch = (input, init) => {
      const url = resolveRequestUrl(input);
      const method = init?.method ?? "GET";
      const headers = new Headers(init?.headers);
      const body = typeof init?.body === "string" ? init.body : "";
      observedUrls.push(url);

      if (url === "https://api.pinterest.com/v5/oauth/token") {
        expect(method).toBe("POST");
        expect(headers.get("Authorization")).toBe(
          `Basic ${Buffer.from("pin-client-id:pin-client-secret").toString("base64")}`,
        );
        expect(body).toContain("grant_type=client_credentials");
        expect(body).toContain("scope=ads%3Aread");
        expect(body).not.toContain("refresh_token");
        return Promise.resolve(
          Response.json({ access_token: "pin-access-123" }),
        );
      }

      if (
        url.includes(
          `/ad_accounts/${DEFAULT_PINTEREST_AD_ACCOUNT_ID}/campaigns?`,
        )
      ) {
        expect(headers.get("Authorization")).toBe("Bearer pin-access-123");
        return Promise.resolve(
          url.includes("bookmark=page-2")
            ? Response.json({
                items: [
                  {
                    id: "cmp-2",
                    name: "Campaign Two",
                    status: "PAUSED",
                    objective_type: "WEB_CONVERSION",
                  },
                ],
                bookmark: null,
              })
            : Response.json({
                items: [
                  {
                    id: "cmp-1",
                    name: "Campaign One",
                    status: "ACTIVE",
                    objective_type: "CONSIDERATION",
                  },
                ],
                bookmark: "page-2",
              }),
        );
      }

      if (
        url.includes(
          `/ad_accounts/${DEFAULT_PINTEREST_AD_ACCOUNT_ID}/ad_groups?`,
        )
      ) {
        expect(new URL(url).searchParams.getAll("campaign_ids")).toEqual([
          "cmp-1",
          "cmp-2",
        ]);
        return Promise.resolve(
          Response.json({
            items: [
              {
                id: "ag-1",
                campaign_id: "cmp-1",
                name: "Ad Group One",
                status: "ACTIVE",
              },
            ],
          }),
        );
      }

      if (
        url.includes(`/ad_accounts/${DEFAULT_PINTEREST_AD_ACCOUNT_ID}/ads?`)
      ) {
        return Promise.resolve(
          Response.json({
            items: [
              {
                id: "ad-1",
                ad_group_id: "ag-1",
                campaign_id: "cmp-1",
                name: "Scout Pin",
                status: "ACTIVE",
                destination_url:
                  "https://scout-for-lol.com/?utm_source=pinterest&utm_campaign=scout-dec",
              },
            ],
          }),
        );
      }

      if (url.includes("/campaigns/analytics?")) {
        expect(url).toContain("start_date=2026-11-06");
        expect(url).toContain("end_date=2026-12-05");
        expect(url).toContain("granularity=DAY");
        expect(new URL(url).searchParams.getAll("campaign_ids")).toEqual([
          "cmp-1",
          "cmp-2",
        ]);
        return Promise.resolve(
          Response.json([
            {
              DATE: "2026-12-04",
              CAMPAIGN_ID: "cmp-1",
              IMPRESSION_1: 1000,
              CLICKTHROUGH_1: 25,
              OUTBOUND_CLICK_1: 20,
              SPEND_IN_MICRO_DOLLAR: 3_500_000,
              TOTAL_CONVERSIONS: 2,
            },
          ]),
        );
      }

      if (url.includes("/ad_groups/analytics?")) {
        return Promise.resolve(
          Response.json([
            {
              DATE: "2026-12-04",
              AD_GROUP_ID: "ag-1",
              IMPRESSION_1: 1000,
              CLICKTHROUGH_1: 25,
              OUTBOUND_CLICK_1: 20,
              SPEND_IN_DOLLAR: 3.5,
            },
          ]),
        );
      }

      if (url.includes("/ads/analytics?")) {
        return Promise.resolve(
          Response.json([
            {
              DATE: "2026-12-04",
              AD_ID: "ad-1",
              IMPRESSION_1: 1000,
              CLICKTHROUGH_1: 25,
              OUTBOUND_CLICK_1: 20,
              SPEND_IN_MICRO_DOLLAR: 3_500_000,
            },
          ]),
        );
      }

      if (
        url ===
        "http://analytics.analytics.svc.cluster.local:7460/api/v1/internal/pinterest-sync"
      ) {
        expect(method).toBe("POST");
        expect(headers.get("Authorization")).toBe(
          "Bearer analytics-secret-token",
        );
        postedPayload = JSON.parse(body);
        return Promise.resolve(
          Response.json({ entitiesUpserted: 4, metricsUpserted: 3 }),
        );
      }

      throw new Error(`Unexpected URL: ${url}`);
    };

    const result = await syncAnalyticsPinterestWithDeps({
      env: FULL_ENV,
      fetchImpl,
      now: () => FIXED_NOW,
    });

    expect(result).toEqual({
      status: "synced",
      adAccountId: DEFAULT_PINTEREST_AD_ACCOUNT_ID,
      startDate: "2026-11-06",
      endDate: "2026-12-05",
      entitiesUpserted: 4,
      metricsUpserted: 3,
    });

    const parsedPayload = PinterestSyncPayloadSchema.parse(postedPayload);
    expect(parsedPayload.entities).toHaveLength(4);
    expect(parsedPayload.dailyMetrics).toHaveLength(3);
    expect(
      parsedPayload.entities.find((entity) => entity.entityId === "cmp-1")
        ?.utmCampaign,
    ).toBe("scout-dec");
    expect(observedUrls.some((url) => url.includes("bookmark=page-2"))).toBe(
      true,
    );
  });
});

describe("syncAnalyticsPinterestWithDeps error handling", () => {
  test("fails rather than publishing an incomplete snapshot when pagination exceeds its bound", async () => {
    let campaignCalls = 0;
    let published = false;
    const fetchImpl: AnalyticsFetch = (input) => {
      const url = resolveRequestUrl(input);
      if (url.endsWith("/oauth/token")) {
        return Promise.resolve(
          Response.json({ access_token: "pin-access-123" }),
        );
      }
      if (url.includes("/campaigns?")) {
        campaignCalls += 1;
        return Promise.resolve(
          Response.json({
            items: [],
            bookmark: `page-${String(campaignCalls)}`,
          }),
        );
      }
      if (url.includes("/ads?"))
        return Promise.resolve(Response.json({ items: [] }));
      if (url.includes("/pinterest-sync")) published = true;
      return Promise.resolve(Response.json({}));
    };
    const caught = await captureSyncFailure(fetchImpl);
    expect(caught).toBeInstanceOf(Error);
    expect(String(caught)).toContain("pagination exceeded the page limit");
    expect(campaignCalls).toBe(50);
    expect(published).toBe(false);
  });

  test("throws non-retryable ApplicationFailure on Pinterest OAuth 401 and redacts secrets", async () => {
    const caught = await captureSyncFailure(oauthUnauthorizedFetch);

    expect(caught).toBeInstanceOf(ApplicationFailure);
    if (caught instanceof ApplicationFailure) {
      expect(caught.nonRetryable).toBe(true);
      expect(caught.type).toBe("PinterestAuthError");
      expect(caught.message).not.toContain("pin-client-secret");
    }
  });

  test("throws non-retryable ApplicationFailure on Pinterest API 403", async () => {
    const caught = await captureSyncFailure(apiForbiddenFetch);

    expect(caught).toBeInstanceOf(ApplicationFailure);
    if (caught instanceof ApplicationFailure) {
      expect(caught.nonRetryable).toBe(true);
      expect(caught.type).toBe("PinterestAuthError");
    }
  });

  test("throws retryable Error on transient Pinterest 503", async () => {
    const caught = await captureSyncFailure(transientFailureFetch);

    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(ApplicationFailure);
  });
});
