import { PostHogFacetSchema } from "@shepherdjerred/ops-model/facets.ts";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { normalizeNativeEvent } from "#domain/normalize.ts";
import { buildSitesCatalog } from "#domain/sites-config.ts";
import { BUILTIN_DASHBOARDS } from "#shared/dashboards.ts";
import { seedAnalyticsFixture } from "./fixture-seed.ts";
import { makeFixtureEvent } from "./fixture-web-events.ts";
import { SqlParamBuilder } from "#infrastructure/prisma/prisma-sql-helpers.ts";
import { PinterestAttributionOutputSchema } from "#shared/ingest-contract.ts";
import {
  runPostHogImport,
  type FetchLike,
} from "#infrastructure/import-posthog.ts";
import { LEGACY_POSTHOG_WRITE_TOKEN } from "#domain/write-token.ts";
import { createInMemoryAnalyticsRepository } from "./in-memory-repository.ts";
import { buildPaidAcquisitionTiles } from "#infrastructure/dashboard-web-scout.ts";

const HogqlBodySchema = z.object({
  query: z.object({ query: z.string() }),
});

const mockPostHogFetch: FetchLike = (_input, init) => {
  const rawBody = typeof init?.body === "string" ? init.body : "{}";
  const parsed = HogqlBodySchema.safeParse(JSON.parse(rawBody));
  const sql = parsed.success ? parsed.data.query.query : "";
  if (sql.includes("FROM events")) {
    return Promise.resolve(
      Response.json({
        columns: ["uuid", "event", "distinct_id", "timestamp", "properties"],
        results: [
          [
            "u-1",
            "$pageview",
            "d-1",
            "2026-12-04T12:00:00Z",
            { $host: "scout-for-lol.com", $pathname: "/" },
          ],
        ],
      }),
    );
  }
  if (sql.includes("pinterestads.campaigns")) {
    return Promise.resolve(
      Response.json({
        columns: ["id", "name", "status", "objective_type"],
        results: [["camp-1", "Scout Campaign", "ACTIVE", "CONSIDERATION"]],
      }),
    );
  }
  if (sql.includes("pinterestads.campaign_analytics")) {
    return Promise.resolve(
      Response.json({
        columns: [
          "date",
          "campaign_id",
          "impression_1",
          "clickthrough_1",
          "outbound_click_1",
          "spend_in_micro_dollar",
          "total_conversions",
        ],
        results: [["2026-12-04", "camp-1", 1000, 50, 40, 5_000_000, 1]],
      }),
    );
  }
  return Promise.resolve(Response.json({ columns: [], results: [] }));
};

describe("Pinterest install event reporting", () => {
  it("reports self-reported versioned install events separately from unavailable historical attribution", async () => {
    const now = new Date("2026-12-05T18:00:00Z");
    const repo = createInMemoryAnalyticsRepository();
    const normalized = normalizeNativeEvent({
      event: "guild_install_attributed",
      distinctId: "normalized",
      properties: {
        site_key: "scout-prod",
        stage: "prod",
        source: "scout-backend",
        utm_source: "pinterest",
        utm_campaign: "winter",
        pinterest_attribution_version: 1,
      },
    });
    expect(normalized.status).toBe("accepted");
    if (normalized.status !== "accepted") throw new Error("event was dropped");
    expect(normalized.event.utmSource).toBe("pinterest");
    expect(normalized.event.source).toBe("scout-backend");
    expect(normalized.event.properties["pinterest_attribution_version"]).toBe(
      1,
    );
    const base = {
      occurredAt: now,
      siteKey: "scout-prod",
      event: "guild_install_attributed",
      source: "scout-backend",
      utmSource: "pinterest",
      utmCampaign: "winter",
      properties: { pinterest_attribution_version: 1 },
    };
    await repo.ingestEvents(
      [
        makeFixtureEvent({ ...base, distinctId: "versioned" }),
        makeFixtureEvent({
          ...base,
          distinctId: "unlabeled",
          utmCampaign: null,
        }),
        makeFixtureEvent({ ...base, distinctId: "old", properties: {} }),
        makeFixtureEvent({
          ...base,
          distinctId: "wrong-source",
          source: "web",
        }),
        makeFixtureEvent({
          ...base,
          distinctId: "wrong-site",
          siteKey: "ts-mc",
        }),
        makeFixtureEvent({
          ...base,
          distinctId: "wrong-event",
          event: "guild_installed",
        }),
        makeFixtureEvent({
          ...base,
          distinctId: "wrong-utm",
          utmSource: "google",
        }),
        makeFixtureEvent({
          ...base,
          distinctId: "old-version",
          properties: { pinterest_attribution_version: "1" },
        }),
      ],
      [],
    );
    const result = await repo.getPinterestAttribution({ days: 1 }, now);
    expect(result.installAttributionAvailable).toBe(false);
    expect(result.summary.guildInstalls).toBe(0);
    expect(result.observedScoutPinterestInstalls).toEqual({
      total: 2,
    });
    const tiles = await buildPaidAcquisitionTiles(repo, 1, "prod", now);
    const installTile = tiles.find(
      (tile) => tile.id === "scout_pinterest_install_events",
    );
    expect(installTile?.description).toContain("Unverified public-ingest");
    expect(installTile?.description).toContain("coverage is incomplete");
    expect(installTile?.kind === "table" && installTile.rows).toEqual([
      { events: 2 },
    ]);
    const unavailableTiles = await buildPaidAcquisitionTiles(
      {
        ...repo,
        getPinterestAttribution: async () => ({
          ...result,
          observedScoutPinterestInstalls: null,
        }),
      },
      1,
      "prod",
      now,
    );
    const unavailableTile = unavailableTiles.find(
      (tile) => tile.id === "scout_pinterest_install_events",
    );
    expect(unavailableTile?.kind === "table" && unavailableTile.rows).toEqual([
      { events: null },
    ]);
    const otherSite = await repo.getPinterestAttribution(
      { days: 1, siteKey: "ts-mc" },
      now,
    );
    expect(otherSite.observedScoutPinterestInstalls?.total).toBe(0);
    const campaign = await repo.getPinterestAttribution(
      { days: 1, campaignId: "missing" },
      now,
    );
    expect(campaign.observedScoutPinterestInstalls).toBeNull();
  });
});

describe("Pinterest attribution", () => {
  it("counts only Pinterest-tagged traffic across sites even without campaign mappings", async () => {
    const now = new Date("2026-12-05T18:00:00Z");
    const repo = createInMemoryAnalyticsRepository();
    const event = (
      siteKey: string,
      distinctId: string,
      utmSource: string,
      utmCampaign: string | null,
    ) =>
      makeFixtureEvent({
        occurredAt: new Date(now.getTime() - 60_000),
        siteKey,
        distinctId,
        event: "$pageview",
        sessionId: distinctId,
        utmSource,
        utmCampaign,
      });
    await repo.ingestEvents(
      [
        event("ts-mc", "storm", "Pinterest", null),
        event("scout-prod", "scout", "pinterest", "mapped"),
        event("scout-prod", "mixed", "Pinterest", null),
        makeFixtureEvent({
          occurredAt: now,
          siteKey: "scout-prod",
          distinctId: "mixed",
          sessionId: "mixed",
          event: "get_started_click",
          utmSource: "Pinterest",
        }),
        event("scout-prod", "unrelated", "google", "mapped"),
        event("ts-mc", "other", "newsletter", "other"),
      ],
      [],
    );
    await repo.upsertPinterestSync({
      entities: [
        {
          entityType: "campaign",
          entityId: "mapped-id",
          name: "Mapped",
          status: "ACTIVE",
          utmCampaign: "mapped",
        },
        {
          entityType: "campaign",
          entityId: "unmapped-id",
          name: "Unmapped",
          status: "ACTIVE",
        },
      ],
      dailyMetrics: [
        {
          day: "2026-12-05",
          entityType: "campaign",
          entityId: "mapped-id",
          impressions: 10,
          clicks: 1,
          outboundClicks: 1,
          spendMicros: 1_000_000,
          conversions: 0,
        },
        {
          day: "2026-12-06",
          entityType: "campaign",
          entityId: "mapped-id",
          impressions: 100,
          clicks: 10,
          outboundClicks: 10,
          spendMicros: 9_000_000,
          conversions: 0,
        },
        {
          day: "2026-12-05",
          entityType: "campaign",
          entityId: "orphan",
          impressions: 100,
          clicks: 10,
          outboundClicks: 10,
          spendMicros: 9_000_000,
          conversions: 0,
        },
      ],
    });

    const all = await repo.getPinterestAttribution({ days: 1 }, now);
    expect(all.summary.sessions).toBe(3);
    expect(PinterestAttributionOutputSchema.safeParse(all).success).toBe(true);
    const legacy = PinterestAttributionOutputSchema.parse({
      ...all,
      adMetricsScope: undefined,
      trafficSiteKey: undefined,
      installAttributionAvailable: undefined,
      summary: { ...all.summary, trafficAvailable: undefined },
    });
    expect(legacy.installAttributionAvailable).toBe(false);
    expect(legacy.adMetricsScope).toBe("unknown");
    expect(legacy.trafficSiteKey).toBeNull();
    expect(legacy.summary.trafficAvailable).toBe(false);
    expect(all.installAttributionAvailable).toBe(false);
    expect(all.summary.trafficAvailable).toBe(true);
    expect(all.adMetricsScope).toBe("account");
    expect(all.trafficSiteKey).toBeNull();
    expect(all.summary.blendedCpiUsd).toBeNull();
    expect(all.summary.impressions).toBe(10);
    expect(all.daily[0]?.impressions).toBe(10);
    expect(all.daily[0]?.sessions).toBe(3);
    expect(
      all.campaigns.find((c) => c.entityId === "mapped-id")?.sessions,
    ).toBe(1);
    expect(
      all.campaigns.find((c) => c.entityId === "unmapped-id")?.trafficAvailable,
    ).toBe(false);
    const scout = await repo.getPinterestAttribution(
      { days: 1, siteKey: "scout-prod" },
      now,
    );
    expect(scout.summary.sessions).toBe(2);
    expect(scout.trafficSiteKey).toBe("scout-prod");
    expect(scout.adMetricsScope).toBe("account");
    expect(scout.summary.impressions).toBe(10);
    const mapped = await repo.getPinterestAttribution(
      { days: 1, campaignId: "mapped-id" },
      now,
    );
    expect(mapped.summary.sessions).toBe(1);
    expect(mapped.adMetricsScope).toBe("campaign");
    expect(mapped.daily[0]?.sessions).toBe(1);
    const unmapped = await repo.getPinterestAttribution(
      { days: 1, campaignId: "unmapped-id" },
      now,
    );
    expect(unmapped.summary.trafficAvailable).toBe(false);
    expect(unmapped.daily[0]?.trafficAvailable).toBe(false);

    const dash = await repo.getDashboard(
      { id: "paid-acquisition", days: 1, stage: "prod" },
      now,
    );
    expect(dash.tiles.map((tile) => tile.title)).toEqual([
      "Pinterest Traffic Summary",
      "Self-reported Scout Pinterest Install Events",
      "Daily Pinterest-tagged Traffic",
      "Scout Pinterest Landing Funnel",
    ]);
    expect(JSON.stringify(dash)).not.toContain("spendUsd");
    expect(JSON.stringify(dash)).not.toContain("Guild Installs");
    const funnel = dash.tiles.find((tile) => tile.id === "paid_funnel");
    expect(
      funnel?.kind === "funnel" && funnel.data.steps.map((step) => step.count),
    ).toEqual([2, 1]);
  });

  it("builds a case-insensitive exact filter without changing exact semantics", () => {
    const sql = new SqlParamBuilder();
    expect(
      sql.filterPredicate({
        key: "utm_source",
        operator: "exact_ci",
        value: " Pinterest ",
      }),
    ).toBe('LOWER(TRIM("utm_source")) = $1');
    expect(sql.values).toEqual(["pinterest"]);
  });
});

describe("in-memory analytics repository & fixture seed", () => {
  it("seeds all 14 sites and serves valid opsFacet, all 6 dashboards, friction, timeline, and attribution", async () => {
    const now = new Date("2026-12-05T18:00:00.000Z");
    const repo = createInMemoryAnalyticsRepository();
    const seeded = await seedAnalyticsFixture(repo, { now });
    expect(seeded.seededSites).toBe(14);
    expect(seeded.seededEvents).toBeGreaterThan(200);

    const sites = await repo.listSites();
    expect(sites).toHaveLength(14);

    const facet = await repo.getOpsFacet(undefined, now);
    const parsedFacet = PostHogFacetSchema.safeParse(facet);
    expect(parsedFacet.success).toBe(true);
    expect(facet.sites.length).toBeGreaterThanOrEqual(14);
    expect(facet.totalPageviews24h).toBeGreaterThan(0);
    expect(facet.funnels.map((f) => f.id)).toEqual([
      "scout",
      "storm",
      "streambot",
    ]);

    for (const meta of BUILTIN_DASHBOARDS) {
      const dash = await repo.getDashboard({ id: meta.id, stage: "prod" }, now);
      expect(dash.tiles).toHaveLength(meta.tileCount);
    }

    const friction = await repo.getFriction(
      { siteKey: "scout-prod", days: 7, stage: "prod", limit: 10 },
      now,
    );
    expect(friction.totals.rageclicks).toBe(4);
    expect(friction.totals.deadClicks).toBe(2);
    expect(friction.hotspots[0]?.selector).toBe(
      "button[data-cta='install-discord']",
    );

    const sampleSession = friction.hotspots[0]?.sampleSessionId ?? "";
    const timeline = await repo.getSessionTimeline({
      sessionId: sampleSession,
    });
    expect(timeline).not.toBeNull();
    expect(timeline?.events.length).toBeGreaterThan(0);

    const pinterest = await repo.getPinterestAttribution({ days: 30 }, now);
    expect(pinterest.campaigns).toHaveLength(1);
    expect(pinterest.installAttributionAvailable).toBe(false);
    expect(pinterest.summary.spendUsd).toBeGreaterThan(0);

    const ai = await repo.getAiReferrals(
      { days: 30, stage: "prod", limit: 20 },
      now,
    );
    expect(ai.summary.pageviews).toBe(7);
    expect(ai.summary.uniqueVisitors).toBe(7);
    expect(ai.summary.sessions).toBe(7);
    expect(ai.summary.sharePercent).toBeGreaterThan(0);
    expect(ai.byProvider.map((p) => p.provider)).toEqual([
      "chatgpt",
      "perplexity",
      "claude",
      "gemini",
    ]);
    const chatgpt = ai.byProvider.find((p) => p.provider === "chatgpt");
    expect(chatgpt).toMatchObject({
      pageviews: 3,
      matchedByReferrer: 2,
      matchedByUtm: 2,
    });
    expect(ai.daily).toHaveLength(30);

    const aiSiteFiltered = await repo.getAiReferrals(
      { days: 30, siteKey: "ts-mc-docs", stage: "prod", limit: 20 },
      now,
    );
    expect(aiSiteFiltered.summary.pageviews).toBe(1);
    expect(aiSiteFiltered.byProvider[0]?.provider).toBe("perplexity");

    const websiteDash = await repo.getDashboard(
      { id: "website-metrics", days: 30, siteKey: "sjer-red", stage: "prod" },
      now,
    );
    const aiTile = websiteDash.tiles.find((t) => t.id === "ai_referrals");
    expect(aiTile?.kind).toBe("table");
    if (aiTile?.kind === "table") {
      expect(aiTile.rows.length).toBeGreaterThanOrEqual(4);
    }
    const organicTile = websiteDash.tiles.find(
      (t) => t.id === "organic_seo_visitors",
    );
    expect(organicTile?.kind).toBe("trend");
    if (organicTile?.kind === "trend") {
      const geminiOnly = await repo.getTrends(
        {
          days: 30,
          siteKey: "sjer-red",
          stage: "prod",
          interval: "day",
          timezone: "UTC",
          filters: [
            {
              key: "referrer_domain",
              operator: "exact",
              value: "gemini.google.com",
            },
          ],
          series: [
            {
              event: "$pageview",
              label: "Gemini",
              math: "dau",
              filters: [],
            },
          ],
        },
        now,
      );
      expect(geminiOnly.series[0]?.total).toBe(1);
      const allGoogle = await repo.getTrends(
        {
          days: 30,
          siteKey: "sjer-red",
          stage: "prod",
          interval: "day",
          timezone: "UTC",
          filters: [
            {
              key: "referrer_domain",
              operator: "contains",
              value: "google",
            },
          ],
          series: [
            {
              event: "$pageview",
              label: "All Google",
              math: "dau",
              filters: [],
            },
          ],
        },
        now,
      );
      expect(organicTile.data.series[0]?.total).toBe(
        (allGoogle.series[0]?.total ?? 0) - 1,
      );
    }
  });

  it("imports PostHog events and Pinterest warehouse rows idempotently", async () => {
    const repo = createInMemoryAnalyticsRepository();
    const catalog = buildSitesCatalog({
      sites: [{ key: "scout-prod", hostname: "scout-for-lol.com" }],
    });

    const first = await runPostHogImport({
      apiKey: "test-key",
      days: 7,
      dryRun: false,
      repo,
      catalog,
      fetchFn: mockPostHogFetch,
      now: new Date("2026-12-05T12:00:00Z"),
    });
    expect(first.eventsInserted).toBe(1);
    expect(first.pinterestEntitiesSynced).toBe(1);
    expect(first.pinterestMetricsSynced).toBe(1);

    const second = await runPostHogImport({
      apiKey: "test-key",
      days: 7,
      dryRun: false,
      repo,
      catalog,
      fetchFn: mockPostHogFetch,
      now: new Date("2026-12-05T12:00:00Z"),
    });
    expect(second.eventsInserted).toBe(0);
    expect(second.eventsDuplicate).toBe(1);
  });
});

describe("organic SEO Gemini exclusion", () => {
  it("excludes Gemini UTM-tagged Google referrals from organic SEO visitors", async () => {
    const now = new Date("2026-12-05T18:00:00.000Z");
    const repo = createInMemoryAnalyticsRepository();
    const events = [
      normalizeNativeEvent({
        event: "$pageview",
        distinctId: "org_1",
        insertId: "org_1",
        timestamp: "2026-12-05T14:00:00.000Z",
        siteKey: "sjer-red",
        host: "sjer.red",
        pathname: "/blog/a",
        referrerDomain: "www.google.com",
      }),
      normalizeNativeEvent({
        event: "$pageview",
        distinctId: "gem_utm_1",
        insertId: "gem_utm_1",
        timestamp: "2026-12-05T15:00:00.000Z",
        siteKey: "sjer-red",
        host: "sjer.red",
        pathname: "/blog/a",
        referrerDomain: "www.google.com",
        utmSource: " Gemini ",
      }),
    ].flatMap((res) => (res.status === "accepted" ? [res.event] : []));
    await repo.ingestEvents(events, []);

    const dash = await repo.getDashboard(
      { id: "website-metrics", days: 7, siteKey: "sjer-red", stage: "prod" },
      now,
    );
    const organicTile = dash.tiles.find((t) => t.id === "organic_seo_visitors");
    expect(organicTile?.kind).toBe("trend");
    if (organicTile?.kind === "trend") {
      expect(organicTile.data.series[0]?.total).toBe(1);
    }
  });
});

describe("write token authorization", () => {
  it("accepts the stored write token and the legacy public token", async () => {
    const repo = createInMemoryAnalyticsRepository();
    const stored = "sjw_storedtoken";
    await repo.seedSites([
      {
        siteKey: "sjer-red",
        hostname: "sjer.red",
        aliases: [],
        writeToken: stored,
      },
    ]);
    expect(await repo.validateWriteToken("sjer-red", stored)).toBe(true);
    expect(
      await repo.validateWriteToken("sjer-red", LEGACY_POSTHOG_WRITE_TOKEN),
    ).toBe(true);
    expect(await repo.validateWriteToken("sjer-red", "sjw_someoneelse")).toBe(
      false,
    );
  });
});
