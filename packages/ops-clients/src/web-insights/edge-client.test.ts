import { describe, expect, test } from "vitest";
import { z } from "zod";
import { EdgeClient } from "./edge-client.ts";
import {
  buildStatusFilterClause,
  normalizeRumDurationMs,
  normalizeRumScore,
} from "./edge-queries.ts";
import type { EdgeFetch } from "./edge-types.ts";

const TEST_TOKEN = "cf-test-token-value";
const ZONE_ID = "zone-001";
const ACCOUNT_ID = "acct-001";

const GraphqlBodySchema = z.object({
  query: z.string(),
  variables: z.record(z.string(), z.unknown()),
});

function toUrlString(input: string | URL | Request): string {
  if (typeof input === "string") {
    return input;
  }
  return input instanceof URL ? input.toString() : input.url;
}

function getHeader(
  headers: RequestInit["headers"],
  key: string,
): string | null {
  return new Headers(headers).get(key);
}

function parseGraphqlBody(init: RequestInit | undefined) {
  const body = typeof init?.body === "string" ? init.body : "{}";
  return GraphqlBodySchema.parse(JSON.parse(body));
}

function httpGraphqlResponse(query: string): Response {
  if (query.includes("httpRequests1dGroups")) {
    return Response.json({
      data: {
        viewer: {
          zones: [
            {
              httpRequests1dGroups: [
                {
                  dimensions: { date: "2026-12-04" },
                  sum: {
                    requests: 1000,
                    cachedRequests: 750,
                    pageViews: 300,
                    bytes: 5_000_000,
                    threats: 2,
                  },
                  uniq: { uniques: 120 },
                },
                {
                  dimensions: { date: "2026-12-05" },
                  sum: {
                    requests: 500,
                    cachedRequests: 250,
                    pageViews: 150,
                    bytes: 2_500_000,
                    threats: 1,
                  },
                  uniq: { uniques: 80 },
                },
              ],
            },
          ],
        },
      },
      errors: null,
    });
  }
  if (query.includes("EdgeTopHosts")) {
    return Response.json({
      data: {
        viewer: {
          zones: [
            {
              httpRequestsAdaptiveGroups: [
                {
                  count: 420,
                  dimensions: { clientRequestHTTPHost: "sjer.red" },
                  sum: { edgeResponseBytes: 1_200_000, visits: 95 },
                },
              ],
            },
          ],
        },
      },
      errors: null,
    });
  }
  if (query.includes("EdgeTopPaths")) {
    return Response.json({
      data: {
        viewer: {
          zones: [
            {
              httpRequestsAdaptiveGroups: [
                {
                  count: 42,
                  dimensions: {
                    clientRequestPath: "/missing",
                    edgeResponseStatus: 404,
                    cacheStatus: "miss",
                  },
                  sum: { edgeResponseBytes: 12_000 },
                },
              ],
            },
          ],
        },
      },
      errors: null,
    });
  }
  return Response.json({
    data: {
      viewer: {
        zones: [
          {
            httpRequestsAdaptiveGroups: [
              {
                count: 80,
                dimensions: { edgeResponseStatus: 200, cacheStatus: "hit" },
                sum: { edgeResponseBytes: 800_000 },
              },
              {
                count: 20,
                dimensions: { edgeResponseStatus: 404, cacheStatus: "miss" },
                sum: { edgeResponseBytes: 20_000 },
              },
            ],
          },
        ],
      },
    },
    errors: null,
  });
}

function telemetryRestResponse(url: string): Response | null {
  if (url.endsWith(`/zones/${ZONE_ID}/bot_management`)) {
    return Response.json({
      success: true,
      errors: [],
      result: {
        ai_bots_protection: "block",
        ai_training: "disallow",
        crawler_protection: "disabled",
        content_bots_protection: "disabled",
        fight_mode: true,
        enable_js: false,
      },
    });
  }
  if (url.endsWith(`/accounts/${ACCOUNT_ID}/rum/site_info/list`)) {
    return Response.json({
      success: true,
      errors: null,
      result: [
        {
          site_tag: "site-abc",
          auto_install: true,
          created: "2026-09-29T20:45:22Z",
          ruleset: {
            zone_tag: ZONE_ID,
            zone_name: "statically-typed.com",
            enabled: true,
          },
        },
      ],
    });
  }
  if (url.endsWith(`/zones/${ZONE_ID}/speed_api/pages`)) {
    return Response.json({
      success: true,
      errors: [],
      result: [
        {
          pageId: "page-1",
          url: "sjer.red/",
          region: { value: "us-central1", label: "Iowa, USA" },
          scheduleEnabled: true,
          tests: [
            {
              id: "test-1",
              date: "2026-12-05T12:00:00.000Z",
              mobileReport: {
                performanceScore: 88,
                ttfb: 45,
                fcp: 1100,
                lcp: 2100,
                tti: 2400,
                tbt: 120,
                si: 1500,
                cls: 0.01,
                state: "COMPLETE",
              },
              desktopReport: {
                performanceScore: 99,
                ttfb: 30,
                fcp: 400,
                lcp: 750,
                tti: 800,
                tbt: 10,
                si: 600,
                cls: 0,
                state: "COMPLETE",
              },
            },
          ],
        },
      ],
    });
  }
  return null;
}

function telemetryGraphqlResponse(query: string): Response {
  if (query.includes("EdgeBotTraffic")) {
    expect(query).toContain("clientRequestPath");
    return Response.json({
      data: {
        viewer: {
          zones: [
            {
              httpRequestsAdaptiveGroups: [
                {
                  count: 30,
                  dimensions: {
                    userAgent: "OAI-SearchBot/1.0",
                    edgeResponseStatus: 200,
                    clientRequestPath: "/posts/ai",
                  },
                  sum: { edgeResponseBytes: 90_000 },
                },
                {
                  count: 10,
                  dimensions: {
                    userAgent: "GPTBot/1.2",
                    edgeResponseStatus: 403,
                    clientRequestPath: "/",
                  },
                  sum: { edgeResponseBytes: 4000 },
                },
              ],
            },
          ],
        },
      },
      errors: null,
    });
  }
  if (query.includes("EdgeRumAnalytics")) {
    return Response.json({
      data: {
        viewer: {
          accounts: [
            {
              rumPageloadEventsAdaptiveGroups: [
                {
                  count: 16,
                  dimensions: {
                    siteTag: "site-abc",
                    requestHost: "statically-typed.com",
                  },
                  sum: { visits: 14 },
                },
              ],
              rumWebVitalsEventsAdaptiveGroups: [
                {
                  count: 12,
                  dimensions: { siteTag: "site-abc" },
                  quantiles: {
                    largestContentfulPaintP75: 1_864_000,
                    interactionToNextPaintP75: -1,
                    cumulativeLayoutShiftP75: 0.02,
                    firstContentfulPaintP75: 1_200_000,
                    timeToFirstByteP75: 466_000,
                  },
                },
              ],
            },
          ],
        },
      },
      errors: null,
    });
  }
  if (query.includes("EdgeDnsAnalytics")) {
    return Response.json({
      data: {
        viewer: {
          zones: [
            {
              dnsAnalyticsAdaptiveGroups: [
                {
                  count: 55,
                  dimensions: {
                    queryName: "missing.sjer.red",
                    queryType: "A",
                    responseCode: "NXDOMAIN",
                  },
                },
              ],
            },
          ],
        },
      },
      errors: null,
    });
  }
  return Response.json({
    data: {
      viewer: {
        accounts: [
          {
            r2OperationsAdaptiveGroups: [
              {
                dimensions: {
                  bucketName: "archives",
                  actionType: "GetObject",
                  actionStatus: "success",
                },
                sum: { requests: 120, responseBytes: 4_000_000 },
              },
            ],
            r2StorageAdaptiveGroups: [
              {
                dimensions: { bucketName: "archives" },
                max: {
                  objectCount: 45,
                  payloadSize: 100_000_000,
                  metadataSize: 8192,
                  uploadCount: 0,
                },
              },
            ],
            r2BandwidthUsageAdaptiveGroups: [
              {
                dimensions: { bucketName: "archives" },
                sum: { bytesDownload: 4_000_000, bytesUpload: 512_000 },
              },
            ],
          },
        ],
      },
    },
    errors: null,
  });
}

const telemetryMockFetch: EdgeFetch = async (input, init) =>
  telemetryRestResponse(toUrlString(input)) ??
  telemetryGraphqlResponse(parseGraphqlBody(init).query);

const authzNullPathFetch: EdgeFetch = async () =>
  Response.json({
    data: null,
    errors: [
      {
        message: "does not have access to the path",
        path: null,
        extensions: { code: "authz" },
      },
    ],
  });

describe("EdgeClient REST and GraphQL helpers", () => {
  test("rejects empty token", () => {
    expect(() => new EdgeClient({ token: "   " })).toThrow("CF_API_TOKEN");
  });

  test("listZones and resolveZone match by domain or ID and list zones on miss", async () => {
    const seenUrls: string[] = [];
    const seenAuth: (string | null)[] = [];
    const mockFetch: EdgeFetch = async (input, init) => {
      seenUrls.push(toUrlString(input));
      seenAuth.push(getHeader(init?.headers, "Authorization"));
      return Response.json({
        success: true,
        errors: [],
        result: [
          {
            id: ZONE_ID,
            name: "sjer.red",
            status: "active",
            plan: { name: "Free Website" },
            account: { id: ACCOUNT_ID },
          },
          {
            id: "zone-002",
            name: "statically-typed.com",
            status: "active",
            plan: { name: "Free Website" },
            account: { id: ACCOUNT_ID },
          },
        ],
      });
    };

    const client = new EdgeClient({ token: TEST_TOKEN, fetch: mockFetch });
    const zones = await client.listZones();
    expect(zones).toEqual([
      {
        id: ZONE_ID,
        name: "sjer.red",
        status: "active",
        planName: "Free Website",
        accountId: ACCOUNT_ID,
      },
      {
        id: "zone-002",
        name: "statically-typed.com",
        status: "active",
        planName: "Free Website",
        accountId: ACCOUNT_ID,
      },
    ]);
    expect(seenUrls[0]).toBe(
      "https://api.cloudflare.com/client/v4/zones?per_page=50",
    );
    expect(seenAuth[0]).toBe(`Bearer ${TEST_TOKEN}`);

    const byName = await client.resolveZone("SJER.RED");
    expect(byName.id).toBe(ZONE_ID);
    const byId = await client.resolveZone("zone-002");
    expect(byId.name).toBe("statically-typed.com");
    await expect(client.resolveZone("missing.example")).rejects.toThrow(
      'Zone "missing.example" not found. Available zones: sjer.red (zone-001), statically-typed.com (zone-002)',
    );
  });

  test("redacts token from REST and GraphQL errors and adds Free-plan retention hint", async () => {
    const restFailFetch: EdgeFetch = async () =>
      new Response(`invalid auth for ${TEST_TOKEN}`, { status: 401 });
    const restClient = new EdgeClient({
      token: TEST_TOKEN,
      fetch: restFailFetch,
    });
    const restErr = await restClient
      .listZones()
      .catch((error: unknown) => error);
    expect(restErr).toBeInstanceOf(Error);
    expect(String(restErr)).not.toContain(TEST_TOKEN);
    expect(String(restErr)).toContain("[REDACTED]");

    const gqlRetentionFetch: EdgeFetch = async () =>
      Response.json({
        data: null,
        errors: [
          {
            message: `zone "${ZONE_ID}" cannot request a time range wider than 4w2d (token ${TEST_TOKEN})`,
            extensions: { code: "quota" },
          },
        ],
      });
    const gqlClient = new EdgeClient({
      token: TEST_TOKEN,
      fetch: gqlRetentionFetch,
    });
    const gqlErr = await gqlClient
      .queryGraphQL("query { viewer { zones { zoneTag } } }", {}, z.unknown())
      .catch((error: unknown) => error);
    expect(gqlErr).toBeInstanceOf(Error);
    expect(String(gqlErr)).toContain("Free-plan analytics datasets");
    expect(String(gqlErr)).toContain("[REDACTED]");
    expect(String(gqlErr)).not.toContain(TEST_TOKEN);
  });

  test("parses Cloudflare GraphQL authz errors when path is null", async () => {
    const client = new EdgeClient({
      token: TEST_TOKEN,
      fetch: authzNullPathFetch,
    });

    await expect(
      client.queryGraphQL(
        "query { viewer { zones { zoneTag } } }",
        {},
        z.unknown(),
      ),
    ).rejects.toThrow(
      "Cloudflare GraphQL error: does not have access to the path",
    );
  });

  test("normalizes status filters and RUM units cleanly", () => {
    expect(buildStatusFilterClause(undefined)).toEqual({});
    expect(buildStatusFilterClause("4xx")).toEqual({
      edgeResponseStatus_geq: 400,
      edgeResponseStatus_lt: 500,
    });
    expect(buildStatusFilterClause("5XX")).toEqual({
      edgeResponseStatus_geq: 500,
      edgeResponseStatus_lt: 600,
    });
    expect(buildStatusFilterClause("530")).toEqual({
      edgeResponseStatus: 530,
    });
    expect(() => buildStatusFilterClause("bogus")).toThrow(
      "Invalid status filter",
    );

    expect(normalizeRumDurationMs(1_864_000)).toBe(1864);
    expect(normalizeRumDurationMs(466_500)).toBe(466.5);
    expect(normalizeRumDurationMs(-1)).toBeNull();
    expect(normalizeRumDurationMs(null)).toBeNull();
    expect(normalizeRumScore(0.0421)).toBe(0.0421);
    expect(normalizeRumScore(-1)).toBeNull();
  });
});

describe("EdgeClient analytics queries", () => {
  test("queries HTTP summary, top hosts, top paths, and status breakdown", async () => {
    const requests: { query: string; variables: Record<string, unknown> }[] =
      [];
    const mockFetch: EdgeFetch = async (_input, init) => {
      const payload = parseGraphqlBody(init);
      requests.push(payload);
      return httpGraphqlResponse(payload.query);
    };

    const client = new EdgeClient({ token: TEST_TOKEN, fetch: mockFetch });

    const summary = await client.getHttpSummary(ZONE_ID, {
      sinceDate: "2026-12-04",
      untilDate: "2026-12-05",
    });
    expect(summary.days).toHaveLength(2);
    expect(summary.days[0]?.cacheHitRatio).toBeCloseTo(0.75);
    expect(summary.totals.requests).toBe(1500);
    expect(summary.totals.cacheHitRatio).toBeCloseTo(1000 / 1500);

    const hosts = await client.getTopHosts(ZONE_ID, {
      sinceIso: "2026-12-04T00:00:00.000Z",
      untilIso: "2026-12-05T00:00:00.000Z",
      limit: 10,
    });
    expect(hosts).toEqual([
      { host: "sjer.red", requests: 420, visits: 95, bytes: 1_200_000 },
    ]);

    const paths = await client.getTopPaths(ZONE_ID, {
      sinceIso: "2026-12-04T00:00:00.000Z",
      untilIso: "2026-12-05T00:00:00.000Z",
      host: "sjer.red",
      statusFilter: "4xx",
      limit: 15,
    });
    expect(paths).toEqual([
      {
        path: "/missing",
        status: 404,
        cacheStatus: "miss",
        requests: 42,
        bytes: 12_000,
      },
    ]);
    expect(requests[2]?.variables["filter"]).toEqual({
      datetime_geq: "2026-12-04T00:00:00.000Z",
      datetime_leq: "2026-12-05T00:00:00.000Z",
      clientRequestHTTPHost: "sjer.red",
      edgeResponseStatus_geq: 400,
      edgeResponseStatus_lt: 500,
    });

    const statuses = await client.getStatusBreakdown(ZONE_ID, {
      sinceIso: "2026-12-04T00:00:00.000Z",
      untilIso: "2026-12-05T00:00:00.000Z",
    });
    expect(statuses[0]?.share).toBeCloseTo(0.8);
    expect(statuses[1]?.share).toBeCloseTo(0.2);
  });

  test("queries bots, bot settings, RUM, DNS, R2, and Speed Observatory", async () => {
    const client = new EdgeClient({
      token: TEST_TOKEN,
      fetch: telemetryMockFetch,
    });

    const bots = await client.getBotTraffic(ZONE_ID, {
      sinceIso: "2026-12-04T00:00:00.000Z",
      untilIso: "2026-12-05T00:00:00.000Z",
      category: "all",
      includePaths: true,
      limit: 50,
    });
    expect(bots.entries).toHaveLength(2);
    expect(bots.entries[0]?.botName).toBe("OAI-SearchBot");
    expect(bots.entries[0]?.category).toBe("ai-search");
    expect(bots.entries[0]?.path).toBe("/posts/ai");
    expect(bots.byCategory).toEqual([
      { category: "ai-search", requests: 30, bytes: 90_000 },
      { category: "ai-training", requests: 10, bytes: 4000 },
    ]);

    const settings = await client.getBotSettings(ZONE_ID);
    expect(settings).toEqual({
      ai_bots_protection: "block",
      ai_training: "disallow",
      crawler_protection: "disabled",
      content_bots_protection: "disabled",
      fight_mode: true,
      enable_js: false,
    });

    const rumSites = await client.listRumSites(ACCOUNT_ID);
    expect(rumSites[0]?.host).toBe("statically-typed.com");
    expect(rumSites[0]?.enabled).toBe(true);

    const rum = await client.getRumAnalytics(ACCOUNT_ID, {
      siteTag: "site-abc",
      sinceIso: "2026-12-04T00:00:00.000Z",
      untilIso: "2026-12-05T00:00:00.000Z",
    });
    expect(rum.webVitals[0]).toEqual({
      siteTag: "site-abc",
      samples: 12,
      lcpP75Ms: 1864,
      inpP75Ms: null,
      clsP75: 0.02,
      fcpP75Ms: 1200,
      ttfbP75Ms: 466,
    });

    const dns = await client.getDnsAnalytics(ZONE_ID, {
      sinceIso: "2026-12-04T00:00:00.000Z",
      untilIso: "2026-12-05T00:00:00.000Z",
      rcode: "nxdomain",
      limit: 25,
    });
    expect(dns).toEqual([
      {
        queryName: "missing.sjer.red",
        queryType: "A",
        responseCode: "NXDOMAIN",
        count: 55,
      },
    ]);

    const r2 = await client.getR2Analytics(ACCOUNT_ID, {
      bucketName: "archives",
      sinceIso: "2026-12-04T00:00:00.000Z",
      untilIso: "2026-12-05T00:00:00.000Z",
    });
    expect(r2.storage[0]?.objectCount).toBe(45);
    expect(r2.bandwidth[0]?.bytesDownload).toBe(4_000_000);
    expect(r2.operations[0]?.actionType).toBe("GetObject");

    const speed = await client.getSpeedObservatory(ZONE_ID);
    expect(speed[0]?.region).toBe("Iowa, USA");
    expect(speed[0]?.latestTest?.mobile?.performanceScore).toBe(88);
    expect(speed[0]?.latestTest?.desktop?.lcpMs).toBe(750);
  });
});
