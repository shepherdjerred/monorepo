import { afterEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import {
  dispatchEdgeSubcommand,
  handleEdgeCommand,
} from "#handlers/web-insights/edge.ts";
import { EdgeClient } from "@shepherdjerred/ops-clients/web-insights/edge-client.ts";
import type { EdgeFetch } from "@shepherdjerred/ops-clients/web-insights/edge-types.ts";
import { getRequestUrl as toUrlString } from "@shepherdjerred/ops-clients/test-support/web-insights.ts";
import { captureConsoleStreams as captureConsole } from "#test/support/web-insights.ts";

const FIXED_NOW = new Date("2026-12-05T18:00:00.000Z");
const TEST_TOKEN = "cf-cli-test-token";
const ZONE_ID = "zone-sjer-red";
const ACCOUNT_ID = "acct-homelab";

const GraphqlBodySchema = z.object({
  query: z.string(),
  variables: z.record(z.string(), z.unknown()),
});

function fixtureRestResponse(url: string): Response | null {
  if (url.includes("/zones?per_page=50")) {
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
      ],
    });
  }
  if (url.endsWith(`/zones/${ZONE_ID}/bot_management`)) {
    return Response.json({
      success: true,
      errors: [],
      result: {
        ai_bots_protection: "disabled",
        ai_training: "disabled",
        crawler_protection: "disabled",
        content_bots_protection: "disabled",
        fight_mode: false,
        enable_js: false,
      },
    });
  }
  if (url.endsWith(`/accounts/${ACCOUNT_ID}/rum/site_info/list`)) {
    return Response.json({
      success: true,
      errors: [],
      result: [
        {
          site_tag: "site-statically",
          auto_install: true,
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
          pageId: "p-1",
          url: "sjer.red/",
          region: { value: "us-central1", label: "Iowa, USA" },
          scheduleEnabled: false,
          tests: [
            {
              id: "t-1",
              date: "2026-12-05T10:00:00.000Z",
              mobileReport: { performanceScore: 84, lcp: 2300 },
              desktopReport: { performanceScore: 98, lcp: 820 },
            },
          ],
        },
      ],
    });
  }
  return null;
}

function fixtureZoneGraphqlResponse(query: string): Response | null {
  if (query.includes("EdgeHttpSummary")) {
    return Response.json({
      data: {
        viewer: {
          zones: [
            {
              httpRequests1dGroups: [
                {
                  dimensions: { date: "2026-12-05" },
                  sum: {
                    requests: 2000,
                    cachedRequests: 1500,
                    pageViews: 400,
                    bytes: 10_485_760,
                    threats: 3,
                  },
                  uniq: { uniques: 250 },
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
                  count: 500,
                  dimensions: { clientRequestHTTPHost: "sjer.red" },
                  sum: { edgeResponseBytes: 2_000_000, visits: 120 },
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
                  count: 19,
                  dimensions: {
                    clientRequestPath: "/old-link",
                    edgeResponseStatus: 404,
                    cacheStatus: "miss",
                  },
                  sum: { edgeResponseBytes: 9500 },
                },
              ],
            },
          ],
        },
      },
      errors: null,
    });
  }
  if (query.includes("EdgeStatusBreakdown")) {
    return Response.json({
      data: {
        viewer: {
          zones: [
            {
              httpRequestsAdaptiveGroups: [
                {
                  count: 90,
                  dimensions: { edgeResponseStatus: 200, cacheStatus: "hit" },
                  sum: { edgeResponseBytes: 1_500_000 },
                },
                {
                  count: 10,
                  dimensions: {
                    edgeResponseStatus: 530,
                    cacheStatus: "dynamic",
                  },
                  sum: { edgeResponseBytes: 5000 },
                },
              ],
            },
          ],
        },
      },
      errors: null,
    });
  }
  if (query.includes("EdgeBotTraffic")) {
    return Response.json({
      data: {
        viewer: {
          zones: [
            {
              httpRequestsAdaptiveGroups: [
                {
                  count: 25,
                  dimensions: {
                    userAgent: "PerplexityBot/1.0",
                    edgeResponseStatus: 200,
                    clientRequestPath: "/blog",
                  },
                  sum: { edgeResponseBytes: 50_000 },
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
                  count: 77,
                  dimensions: {
                    queryName: "www.sjer.red",
                    queryType: "AAAA",
                    responseCode: "NOERROR",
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
  return null;
}

function fixtureAccountGraphqlResponse(query: string): Response {
  if (query.includes("EdgeRumAnalytics")) {
    return Response.json({
      data: {
        viewer: {
          accounts: [
            {
              rumPageloadEventsAdaptiveGroups: [
                {
                  count: 18,
                  dimensions: {
                    siteTag: "site-statically",
                    requestHost: "statically-typed.com",
                  },
                  sum: { visits: 15 },
                },
              ],
              rumWebVitalsEventsAdaptiveGroups: [
                {
                  count: 12,
                  dimensions: { siteTag: "site-statically" },
                  quantiles: {
                    largestContentfulPaintP75: 1_800_000,
                    interactionToNextPaintP75: 120_000,
                    cumulativeLayoutShiftP75: 0.01,
                    firstContentfulPaintP75: 900_000,
                    timeToFirstByteP75: 320_000,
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
                  bucketName: "public-assets",
                  actionType: "GetObject",
                  actionStatus: "success",
                },
                sum: { requests: 340, responseBytes: 12_000_000 },
              },
            ],
            r2StorageAdaptiveGroups: [
              {
                dimensions: { bucketName: "public-assets" },
                max: {
                  objectCount: 99,
                  payloadSize: 52_428_800,
                  metadataSize: 4096,
                  uploadCount: 1,
                },
              },
            ],
            r2BandwidthUsageAdaptiveGroups: [
              {
                dimensions: { bucketName: "public-assets" },
                sum: { bytesDownload: 12_000_000, bytesUpload: 1_000_000 },
              },
            ],
          },
        ],
      },
    },
    errors: null,
  });
}

const fixtureMockFetch: EdgeFetch = async (input, init) => {
  const restMatch = fixtureRestResponse(toUrlString(input));
  if (restMatch !== null) {
    return restMatch;
  }
  const body = typeof init?.body === "string" ? init.body : "{}";
  const payload = GraphqlBodySchema.parse(JSON.parse(body));
  return (
    fixtureZoneGraphqlResponse(payload.query) ??
    fixtureAccountGraphqlResponse(payload.query)
  );
};

function createFixtureClient(): EdgeClient {
  return new EdgeClient({ token: TEST_TOKEN, fetch: fixtureMockFetch });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("toolkit edge CLI lazy credential resolution & validation", () => {
  test("prints help without resolving credentials", async () => {
    const resolveClient = vi.fn(async () => createFixtureClient());
    const { out } = captureConsole();

    await dispatchEdgeSubcommand(undefined, [], { resolveClient });
    await dispatchEdgeSubcommand("--help", [], { resolveClient });
    await dispatchEdgeSubcommand("bots", ["--help"], { resolveClient });
    await dispatchEdgeSubcommand("summary", ["-h"], { resolveClient });

    expect(resolveClient).not.toHaveBeenCalled();
    expect(out).toHaveLength(4);
    expect(out[0]).toContain("toolkit edge - Cloudflare edge analytics");
  });

  test("validates subcommand and flags BEFORE resolving credentials", async () => {
    const resolveClient = vi.fn(async () => createFixtureClient());

    await expect(
      dispatchEdgeSubcommand("bogus", [], { resolveClient }),
    ).rejects.toThrow("Unknown edge subcommand: bogus");

    await expect(
      dispatchEdgeSubcommand("summary", [], { resolveClient }),
    ).rejects.toThrow("Missing required flag --zone");

    await expect(
      dispatchEdgeSubcommand(
        "summary",
        ["--zone", "sjer.red", "--since", "bad"],
        { resolveClient },
      ),
    ).rejects.toThrow("Invalid --since");

    await expect(
      dispatchEdgeSubcommand(
        "paths",
        ["--zone", "sjer.red", "--status", "999"],
        { resolveClient },
      ),
    ).rejects.toThrow("Invalid status filter");

    await expect(
      dispatchEdgeSubcommand(
        "bots",
        ["--zone", "sjer.red", "--category", "scrapers"],
        { resolveClient },
      ),
    ).rejects.toThrow("Invalid --category");

    await expect(
      dispatchEdgeSubcommand("dns", ["--zone", "sjer.red", "--rcode", "BAD"], {
        resolveClient,
      }),
    ).rejects.toThrow("Invalid --rcode");

    await expect(
      dispatchEdgeSubcommand("hosts", ["--zone", "sjer.red", "--limit", "0"], {
        resolveClient,
      }),
    ).rejects.toThrow("Invalid --limit");

    await expect(
      dispatchEdgeSubcommand("zones", ["extra-positional"], { resolveClient }),
    ).rejects.toThrow("Unexpected positional argument");

    expect(resolveClient).not.toHaveBeenCalled();
  });

  test("handleEdgeCommand prints error to stderr and exits 1", async () => {
    const { err } = captureConsole();
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("EXIT_CALLED");
    });

    await expect(handleEdgeCommand("unknown-sub", [])).rejects.toThrow(
      "EXIT_CALLED",
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(err.join("\n")).toContain("Unknown edge subcommand: unknown-sub");
  });
});

describe("toolkit edge CLI subcommands", () => {
  test("dispatches all 10 subcommands in table and JSON formats", async () => {
    const client = createFixtureClient();
    const deps = {
      resolveClient: async () => client,
      now: FIXED_NOW,
    };
    const { out } = captureConsole();

    await dispatchEdgeSubcommand("zones", [], deps);
    expect(out.at(-1)).toContain("sjer.red");
    expect(out.at(-1)).toContain("Free Website");

    await dispatchEdgeSubcommand("zones", ["--json"], deps);
    expect(JSON.parse(out.at(-1) ?? "[]")).toHaveLength(1);

    await dispatchEdgeSubcommand(
      "summary",
      ["--zone", "sjer.red", "--since", "7d"],
      deps,
    );
    expect(out.at(-1)).toContain("75.0%");
    expect(out.at(-1)).toContain("10.0 MB");

    await dispatchEdgeSubcommand(
      "hosts",
      ["--zone", "sjer.red", "--since", "24h", "--limit", "10"],
      deps,
    );
    expect(out.at(-1)).toContain("## Top Hosts: sjer.red (24h)");

    await dispatchEdgeSubcommand(
      "paths",
      [
        "--zone",
        "sjer.red",
        "--host",
        "sjer.red",
        "--status",
        "4xx",
        "--limit",
        "10",
      ],
      deps,
    );
    expect(out.at(-1)).toContain("/old-link");

    await dispatchEdgeSubcommand(
      "statuses",
      ["--zone", "sjer.red", "--since", "24h"],
      deps,
    );
    expect(out.at(-1)).toContain("90.0%");
    expect(out.at(-1)).toContain("530");

    await dispatchEdgeSubcommand(
      "bots",
      [
        "--zone",
        "sjer.red",
        "--category",
        "ai-search",
        "--paths",
        "--settings",
        "--limit",
        "20",
      ],
      deps,
    );
    expect(out.at(-1)).toContain("PerplexityBot");
    expect(out.at(-1)).toContain("/blog");
    expect(out.at(-1)).toContain("ai_bots_protection");

    await dispatchEdgeSubcommand(
      "bots",
      ["--zone", "sjer.red", "--settings", "--json"],
      deps,
    );
    const botsJson = z
      .object({
        zone: z.string(),
        settings: z.object({ ai_bots_protection: z.string().nullable() }),
        entries: z.array(z.unknown()),
      })
      .parse(JSON.parse(out.at(-1) ?? "{}"));
    expect(botsJson.zone).toBe("sjer.red");
    expect(botsJson.settings.ai_bots_protection).toBe("disabled");

    await dispatchEdgeSubcommand(
      "rum",
      ["--site", "statically-typed.com", "--since", "24h"],
      deps,
    );
    expect(out.at(-1)).toContain("statically-typed.com");
    expect(out.at(-1)).toContain("1,800 ms");

    await dispatchEdgeSubcommand(
      "dns",
      ["--zone", "sjer.red", "--rcode", "NOERROR", "--limit", "10"],
      deps,
    );
    expect(out.at(-1)).toContain("www.sjer.red");
    expect(out.at(-1)).toContain("NOERROR");

    await dispatchEdgeSubcommand(
      "r2",
      ["--bucket", "public-assets", "--since", "24h"],
      deps,
    );
    expect(out.at(-1)).toContain("public-assets");
    expect(out.at(-1)).toContain("50.0 MB");

    await dispatchEdgeSubcommand("speed", ["--zone", "sjer.red"], deps);
    expect(out.at(-1)).toContain("Iowa, USA");
    expect(out.at(-1)).toContain("2,300 ms");
  });
});
