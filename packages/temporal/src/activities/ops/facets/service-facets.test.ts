import { describe, expect, test } from "vitest";
import { DEFAULT_OFF_EXCEPTION_STATUSES } from "@shepherdjerred/feature-flags/exception-status.ts";
import {
  managedFlagInventory,
  ManagedFlagInventorySchema,
} from "@shepherdjerred/feature-flags/managed-flag-inventory.ts";
import { CloudflareClient } from "@shepherdjerred/ops-clients/cloudflare.ts";
import { GolinkClient } from "@shepherdjerred/ops-clients/golink.ts";
import { TailscaleClient } from "@shepherdjerred/ops-clients/tailscale.ts";
import { ServiceIndex } from "@shepherdjerred/ops-model/catalog.ts";
import {
  BugsinkFacetSchema,
  CloudflareFacetSchema,
  FlagsFacetSchema,
  GitHubFacetSchema,
  GolinkFacetSchema,
  AnalyticsFacetSchema,
  TailscaleFacetSchema,
  TrackerFacetSchema,
} from "@shepherdjerred/ops-model/facets.ts";
import { register } from "#observability/metrics.ts";
import {
  buildBugsinkFacet,
  recordBugsinkFacetGauges,
} from "./bugsink-facet.ts";
import {
  cachedRdapExpiryDays,
  clearRdapCacheForTests,
  collectCloudflareFacet,
} from "./cloudflare-facet.ts";
import { collectFlagsFacet } from "./flags-facet.ts";
import { buildGitHubFacet } from "./github-facet.ts";
import { collectGolinkFacet } from "./golink-facet.ts";
import { recordAnalyticsFacetGauges } from "./analytics-facet.ts";
import { collectTailscaleFacet } from "./tailscale-facet.ts";
import { buildTrackerFacet } from "./tracker-facet.ts";

const now = new Date("2026-11-21T22:00:00.000Z");
const services = new ServiceIndex();

describe("github and analytics facets", () => {
  test("github facet populates openPrs, merged7d, mergesByAuthor7d, and rateLimits", () => {
    const facet = buildGitHubFacet({
      open: [
        {
          number: 901,
          title: "feat(birmel): improve voice queue",
          url: "https://github.com/shepherdjerred/monorepo/pull/901",
          author: { login: "derrej", kind: "user" },
          draft: false,
          createdAt: "2026-11-21T16:00:00Z",
          updatedAt: "2026-11-21T20:00:00Z",
          reviewDecision: "APPROVED",
          mergeable: "MERGEABLE",
          branch: "feat/voice-queue",
          baseRefName: "main",
          headOid: "sha1",
          exactHeadApproved: true,
          labels: ["ready"],
          checks: "SUCCESS",
        },
      ],
      merged30d: [
        {
          number: 900,
          title: "fix(tracker): speed up forum query",
          url: "https://github.com/shepherdjerred/monorepo/pull/900",
          branch: "fix/forum",
          author: { login: "shepherdjerred", kind: "user" },
          createdAt: "2026-11-20T08:00:00Z",
          mergedAt: "2026-11-20T10:00:00Z",
        },
      ],
      rateLimits: {
        graphql: {
          used: 120,
          limit: 5000,
          remaining: 4880,
          resetAt: "2026-11-21T23:00:00Z",
        },
        core: null,
      },
      now,
    });

    expect(GitHubFacetSchema.safeParse(facet).success).toBe(true);
    expect(facet.openPrs[0]).toMatchObject({
      number: 901,
      authorKind: "agent",
      ageHours: 6,
      baseRefName: "main",
      exactHeadApproved: true,
      isRenovate: false,
    });
    expect(facet.mergesByAuthor7d).toEqual({ shepherdjerred: 1 });
  });

  test("analytics facet gauges record pageviews, dau, and lcp", async () => {
    const facet = {
      totalPageviews24h: 450,
      totalDau24h: 110,
      totalWau7d: 620,
      totalExceptions24h: 1,
      sites: [
        {
          siteKey: "sjer-red",
          host: "sjer.red",
          pageviews24h: 450,
          dau24h: 110,
          wau7d: 620,
          dailySeries7d: [50, 60, 55, 70, 80, 65, 70],
          p75LcpMs: 920,
          p75InpMs: 44,
          exceptions24h: 1,
          rageclicks24h: 2,
        },
      ],
      topPages: [{ host: "sjer.red", path: "/", pageviews24h: 210 }],
      topReferrers: [{ referrer: "github.com", pageviews24h: 35 }],
      funnels: [],
    };

    expect(AnalyticsFacetSchema.safeParse(facet).success).toBe(true);

    recordAnalyticsFacetGauges(facet);
    const metrics = await register.metrics();
    expect(metrics).toContain(
      'analytics_site_pageviews_24h{site="sjer-red",host="sjer.red",component="temporal-worker"} 450',
    );
    expect(metrics).toContain(
      'analytics_site_dau_24h{site="sjer-red",host="sjer.red",component="temporal-worker"} 110',
    );
    expect(metrics).toContain(
      'analytics_site_lcp_p75_ms{site="sjer-red",host="sjer.red",component="temporal-worker"} 920',
    );
  });
});

describe("bugsink, tracker, and flags facets", () => {
  test("bugsink facet summarizes active, stale, muted, digested events, and sets gauge", async () => {
    const facet = buildBugsinkFacet({
      projectsWithIssues: [
        {
          project: {
            id: 2,
            slug: "birmel",
            name: "Birmel",
            digested_event_count: 85,
          },
          issues: [
            {
              id: "iss-1",
              projectId: 2,
              firstSeen: "2026-11-20T00:00:00Z",
              lastSeen: "2026-11-21T20:00:00Z",
              events: 40,
              type: "Error",
              value: "Voice timeout",
              transaction: "connectVoice",
              muted: false,
            },
            {
              id: "iss-2",
              projectId: 2,
              firstSeen: "2026-10-01T00:00:00Z",
              lastSeen: "2026-10-10T00:00:00Z",
              events: 5,
              type: "Warn",
              value: "Old stale",
              transaction: "init",
              muted: false,
            },
            {
              id: "iss-3",
              projectId: 2,
              firstSeen: "2026-11-20T00:00:00Z",
              lastSeen: "2026-11-21T00:00:00Z",
              events: 10,
              type: "Noise",
              value: "Muted",
              transaction: "noop",
              muted: true,
            },
          ],
        },
      ],
      now,
    });

    expect(BugsinkFacetSchema.safeParse(facet).success).toBe(true);
    expect(facet.totalUnresolved).toBe(2);
    expect(facet.totalDigestedEvents).toBe(85);
    expect(facet.projects[0]).toMatchObject({
      slug: "birmel",
      activeIssues7d: 1,
      staleIssues: 1,
      mutedIssues: 1,
      digestedEventsTotal: 85,
      topIssueTitle: "Error: Voice timeout",
    });

    recordBugsinkFacetGauges(facet);
    const metrics = await register.metrics();
    expect(metrics).toContain(
      'bugsink_project_digested_events{project="birmel",component="temporal-worker"} 85',
    );
  });

  test("tracker facet aggregates teams, notices, projects, and urgent issues", () => {
    const facet = buildTrackerFacet({
      overview: {
        open: [
          {
            id: "1",
            identifier: "SJ-10",
            title: "Review storage budget",
            url: "https://tracker.tailnet-1a49.ts.net/issues/SJ-10",
            createdAt: "2026-11-21T00:00:00Z",
            projectSlug: "infra",
            team: "SJ",
            stateType: "triage",
          },
          {
            id: "2",
            identifier: "AI-20",
            title: "Automate cache check",
            url: "https://tracker.tailnet-1a49.ts.net/issues/AI-20",
            createdAt: "2026-11-20T00:00:00Z",
            projectSlug: "devex",
            team: "AI",
            stateType: "started",
          },
        ],
        counts: { SJ: { triage: 1 }, AI: { started: 1 } },
        triage: [
          {
            id: "1",
            identifier: "SJ-10",
            title: "Review storage budget",
            url: "https://tracker.tailnet-1a49.ts.net/issues/SJ-10",
            createdAt: "2026-11-21T00:00:00Z",
            team: "SJ",
            stateType: "triage",
          },
        ],
      },
      notices: [
        {
          id: "n1",
          identifier: "FM-5",
          kind: "notice",
          title: "Deploying Hub 2.0",
          url: "https://tracker.tailnet-1a49.ts.net/forum/FM-5",
          scopes: ["ops"],
          creatorKey: "derrej",
          ownerKey: "derrej",
          exitCondition: null,
          expiresAt: null,
          replyCount: 0,
          answered: false,
          createdAt: "2026-11-21T20:00:00Z",
          lastActivityAt: "2026-11-21T21:00:00Z",
        },
      ],
      projects: [
        {
          id: "p1",
          slug: "devex",
          name: "Developer Experience",
          url: "https://tracker.tailnet-1a49.ts.net/projects/devex",
          open: 4,
          completed: 30,
          completed7d: 6,
        },
      ],
      throughput: {
        total: 14,
        byTeam: { AI: 12, SJ: 2 },
        byProject: { devex: 6 },
        issues: [],
      },
    });

    expect(TrackerFacetSchema.safeParse(facet).success).toBe(true);
    expect(facet.openByTeam).toEqual({ SJ: 1, AI: 1 });
    expect(facet.triageCount).toBe(1);
    expect(facet.completed7dCount).toBe(14);
    expect(facet.activeNotices[0]?.identifier).toBe("FM-5");
    expect(facet.projects[0]).toMatchObject({ slug: "devex", team: "AI" });
    expect(facet.urgentIssues[0]?.identifier).toBe("SJ-10");
  });

  test("flags facet emits unknown on static/500, detects live drift, and surfaces malformed snapshots", async () => {
    const staticFacet = await collectFlagsFacet({ flagsUrl: "", now });
    expect(FlagsFacetSchema.safeParse(staticFacet).success).toBe(true);
    expect(managedFlagInventory.namespaces.length).toBeGreaterThan(0);
    expect(staticFacet.namespaces).toHaveLength(
      managedFlagInventory.namespaces.length,
    );
    expect(staticFacet.totalFlags).toBeGreaterThan(0);
    expect(
      staticFacet.namespaces.every((ns) => ns.prodStatus === "unknown"),
    ).toBe(true);

    const unavailableFacet = await collectFlagsFacet({
      flagsUrl: "http://flags:7361",
      now,
      fetcher: () =>
        Promise.resolve(new Response("upstream error", { status: 500 })),
    });
    expect(
      unavailableFacet.namespaces.every((ns) => ns.prodStatus === "unknown"),
    ).toBe(true);

    const driftedFacet = await collectFlagsFacet({
      flagsUrl: "http://flags:7361",
      now,
      fetcher: createEmptyFlagsFetch,
    });
    expect(FlagsFacetSchema.safeParse(driftedFacet).success).toBe(true);
    expect(
      driftedFacet.namespaces.every((ns) => ns.prodStatus === "missing"),
    ).toBe(true);

    await expect(
      collectFlagsFacet({
        flagsUrl: "http://flags:7361",
        now,
        fetcher: () =>
          Promise.resolve(Response.json({ flags: [{ key: 123 }] })),
      }),
    ).rejects.toThrow();
  });
});

function createStructuredFlagsInventory(experimentId: string) {
  const baseFlag = {
    namespace: "scout",
    owner: "scout",
    source: "scout",
    purpose: "test",
    type: "boolean" as const,
    default: false,
    rollouts: [],
    rules: [],
    thresholdRollouts: [],
  };
  return ManagedFlagInventorySchema.parse({
    version: 3,
    namespaces: [{ key: "scout", name: "Scout", description: "Scout flags" }],
    environments: [
      { key: "prod", overrides: [] },
      { key: "beta", overrides: [] },
    ],
    exemptions: [],
    flags: [
      {
        ...baseFlag,
        key: "overdue-implementing",
        defaultOffExceptions: [
          {
            environment: "prod",
            status: "implementing",
            reason: "still building",
            issue: "AI-10",
            enableWhen: "PR merged",
            reviewBy: "2026-11-01",
          },
        ],
      },
      {
        ...baseFlag,
        key: "overdue-rollout-gated",
        defaultOffExceptions: [
          {
            environment: "prod",
            status: "rollout_gated",
            reason: "awaiting experiment read",
            issue: "AI-11",
            enableWhen: "experiment passes",
            reviewBy: "2026-11-15",
            experimentId,
          },
        ],
      },
      {
        ...baseFlag,
        key: "future-implementing",
        defaultOffExceptions: [
          {
            environment: "prod",
            status: "implementing",
            reason: "in progress",
            issue: "AI-12",
            enableWhen: "feature ready",
            reviewBy: "2026-12-01",
          },
        ],
      },
      {
        ...baseFlag,
        key: "past-product-review",
        defaultOffExceptions: [
          {
            environment: "prod",
            status: "product_review",
            reason: "ready for review",
            enableWhen: "owner signs off",
            whereToTest: "https://beta.scout.sjer.red",
            reviewBy: "2026-10-01",
          },
        ],
      },
      {
        ...baseFlag,
        key: "past-beta-only-and-parked",
        defaultOffExceptions: [
          {
            environment: "beta",
            status: "beta_only",
            reason: "beta preview",
            enableWhen: "beta validated",
            reviewBy: "2026-09-01",
          },
          {
            environment: "prod",
            status: "parked",
            reason: "paused work",
            issue: "AI-13",
            enableWhen: "resumed",
            reviewBy: "2026-10-15",
          },
        ],
      },
      {
        ...baseFlag,
        key: "beta-alerting-prod-review",
        defaultOffExceptions: [
          {
            environment: "beta",
            status: "implementing",
            reason: "beta setup",
            issue: "AI-14",
            enableWhen: "beta wired",
            reviewBy: "2026-12-10",
          },
          {
            environment: "prod",
            status: "product_review",
            reason: "prod sign-off",
            enableWhen: "owner approval",
            whereToTest: "https://beta.scout.sjer.red/demo",
            reviewBy: "2026-11-25",
          },
        ],
      },
    ],
  });
}

describe("flags facet structured exception statuses", () => {
  test("counts statuses, alerts only on overdue alerting statuses, and preserves primary metadata", async () => {
    expect(
      FlagsFacetSchema.shape.flags.element.shape.exceptionStatus.unwrap()
        .options,
    ).toEqual([...DEFAULT_OFF_EXCEPTION_STATUSES]);

    const experimentId = "11111111-1111-4111-8111-111111111111";
    const facet = await collectFlagsFacet({
      flagsUrl: "",
      inventory: createStructuredFlagsInventory(experimentId),
      now,
    });
    expect(FlagsFacetSchema.safeParse(facet).success).toBe(true);
    expect(facet.defaultOffExceptionsCount).toBe(8);
    expect(facet.overdueExceptionsCount).toBe(2);
    expect(facet.productReviewCount).toBe(2);
    expect(facet.implementingCount).toBe(3);
    expect(facet.rolloutGatedCount).toBe(1);

    const byKey = new Map(facet.flags.map((flag) => [flag.key, flag]));
    expect(byKey.get("overdue-rollout-gated")).toMatchObject({
      exceptionStatus: "rollout_gated",
      issue: "AI-11",
      experimentId,
      defaultOffReason: "awaiting experiment read",
      reviewBy: "2026-11-15",
    });
    expect(byKey.get("past-product-review")).toMatchObject({
      exceptionStatus: "product_review",
      whereToTest: "https://beta.scout.sjer.red",
      defaultOffReason: "ready for review",
      reviewBy: "2026-10-01",
    });
    // Prefers prod over beta for primary metadata even when beta appears first.
    expect(byKey.get("past-beta-only-and-parked")).toMatchObject({
      exceptionStatus: "parked",
      issue: "AI-13",
      defaultOffReason: "paused work",
      reviewBy: "2026-09-01",
    });
    // Prefers prod for primary metadata, and prefers earliest alerting reviewBy over non-alerting reviewBy.
    expect(byKey.get("beta-alerting-prod-review")).toMatchObject({
      exceptionStatus: "product_review",
      whereToTest: "https://beta.scout.sjer.red/demo",
      defaultOffReason: "prod sign-off",
      reviewBy: "2026-12-10",
    });
  });
});

function createEmptyFlagsFetch(input: string | URL | Request) {
  const href =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
  const match = /\/v1\/deployments\/([^/]+)\/([^/]+)\/snapshot$/u.exec(
    new URL(href).pathname,
  );
  const deployment =
    match === null
      ? "unknown/prod"
      : `${decodeURIComponent(match[1] ?? "")}/${decodeURIComponent(match[2] ?? "")}`;
  return Promise.resolve(Response.json({ deployment, revision: 1, flags: [] }));
}

function createFakeCloudflareFetch(onRdap: () => void) {
  return (input: string | URL | Request) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    if (url.startsWith("https://rdap.org/domain/")) {
      onRdap();
      return Promise.resolve(
        Response.json({
          events: [
            { eventAction: "expiration", eventDate: "2027-09-21T00:00:00Z" },
          ],
        }),
      );
    }
    if (url.includes("/zones?")) {
      return Promise.resolve(
        Response.json({
          success: true,
          result: [
            { id: "z1", name: "sjer.red", status: "active", paused: false },
          ],
        }),
      );
    }
    if (url.includes("/dnssec")) {
      return Promise.resolve(
        Response.json({ success: true, result: { status: "active" } }),
      );
    }
    if (url.endsWith("/dns_records?per_page=1")) {
      return Promise.resolve(
        Response.json({
          success: true,
          result: [],
          result_info: { total_count: 25 },
        }),
      );
    }
    if (url.includes("/dns_records")) {
      return Promise.resolve(
        Response.json({
          success: true,
          result: [
            { id: "1", type: "TXT", name: "sjer.red", content: "v=spf1 -all" },
            {
              id: "2",
              type: "TXT",
              name: "_dmarc.sjer.red",
              content: "v=DMARC1; p=reject;",
            },
            { id: "3", type: "MX", name: "sjer.red", content: "mx.sjer.red" },
            {
              id: "4",
              type: "TXT",
              name: "_mta-sts.sjer.red",
              content: "v=STSv1; id=1",
            },
          ],
        }),
      );
    }
    if (url.includes("/r2/buckets")) {
      return Promise.resolve(
        Response.json({
          success: true,
          result: { buckets: [{ name: "backups" }] },
        }),
      );
    }
    return Promise.resolve(
      Response.json(
        url.endsWith("/graphql")
          ? {
              data: {
                viewer: {
                  accounts: [
                    {
                      r2StorageAdaptiveGroups: [
                        {
                          dimensions: { bucketName: "backups" },
                          max: {
                            payloadSize: 4096,
                            metadataSize: 0,
                            objectCount: 3,
                          },
                        },
                      ],
                    },
                  ],
                },
              },
            }
          : { success: true, result: [] },
      ),
    );
  };
}

describe("cloudflare, tailscale, and golink facets", () => {
  test("cloudflare facet caches RDAP for 1h, evaluates 7-check matrix, and sets R2 gauge", async () => {
    clearRdapCacheForTests();
    let rdapCalls = 0;
    const fakeFetch = createFakeCloudflareFetch(() => {
      rdapCalls += 1;
    });

    const firstDays = await cachedRdapExpiryDays({
      domain: "sjer.red",
      fetchImpl: fakeFetch,
      now,
    });
    const secondDays = await cachedRdapExpiryDays({
      domain: "sjer.red",
      fetchImpl: fakeFetch,
      now: new Date(now.getTime() + 5 * 60_000),
    });
    expect(firstDays).toBe(secondDays);
    expect(rdapCalls).toBe(1);

    const client = new CloudflareClient({
      apiToken: "cf-test",
      accountId: "acc-1",
      fetch: fakeFetch,
    });
    const facet = await collectCloudflareFacet({
      apiToken: "cf-test",
      accountId: "acc-1",
      client,
      fetchImpl: fakeFetch,
      now,
    });
    expect(facet).toBeDefined();
    expect(CloudflareFacetSchema.safeParse(facet).success).toBe(true);
    expect(facet?.domains[0]).toMatchObject({
      domain: "sjer.red",
      dnssec: "ok",
      spf: "ok",
      dmarc: "ok",
      mx: "ok",
      mtaSts: "ok",
      tls: "ok",
      recordCount: 25,
    });
    const metrics = await register.metrics();
    expect(metrics).toContain(
      'cloudflare_r2_storage_bytes{bucket="backups",component="temporal-worker"} 4096',
    );
  });

  test("tailscale facet handles unconfigured gracefully and sets online gauge when configured", async () => {
    const unconfigured = await collectTailscaleFacet({
      services,
      apiKey: "",
      oauthClientId: "",
      oauthClientSecret: "",
    });
    expect(TailscaleFacetSchema.safeParse(unconfigured).success).toBe(true);
    expect(unconfigured.devices).toEqual([]);
    expect(unconfigured.clusterServicesCount).toBeGreaterThan(0);

    const client = new TailscaleClient({
      apiKey: "tskey-test",
      fetch: () =>
        Promise.resolve(
          Response.json({
            devices: [
              {
                id: "d1",
                name: "torvalds.tailnet",
                hostname: "torvalds",
                os: "linux",
                clientVersion: "1.90.0",
                connectedToControl: true,
                expires: "2026-11-28T00:00:00Z",
              },
            ],
          }),
        ),
    });
    const configured = await collectTailscaleFacet({
      services,
      client,
      now,
    });
    expect(TailscaleFacetSchema.safeParse(configured).success).toBe(true);
    expect(configured.onlineDevices).toBe(1);
    expect(configured.expiringKeysSoon).toBe(1);
    const metrics = await register.metrics();
    expect(metrics).toContain(
      'tailscale_devices_online{component="temporal-worker"} 1',
    );
  });

  test("golink facet aggregates links and shadows by tier", async () => {
    const client = new GolinkClient({
      baseUrl: "http://golink:7352",
      fetch: () =>
        Promise.resolve(
          Response.json({
            links: [
              {
                short: "hub",
                targetUrl: "https://hub.tailnet-1a49.ts.net",
                kind: "manual",
                clicks: 12,
                shadows: {
                  kind: "ingress",
                  targetUrl: "https://alert-dashboard.tailnet-1a49.ts.net",
                },
              },
            ],
          }),
        ),
    });
    const facet = await collectGolinkFacet({ client });
    expect(facet).toBeDefined();
    expect(() => GolinkFacetSchema.parse(facet)).not.toThrow();
    expect(facet?.countsByTier).toEqual({ manual: 1 });
    expect(facet?.links[0]?.shadows).toEqual(["ingress"]);
  });
});
