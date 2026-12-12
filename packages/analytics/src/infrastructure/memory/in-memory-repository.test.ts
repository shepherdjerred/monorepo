import { AnalyticsFacetSchema } from "@shepherdjerred/ops-model/facets.ts";
import { describe, expect, it } from "vitest";
import { normalizeNativeEvent } from "#domain/normalize.ts";
import { BUILTIN_DASHBOARDS } from "#shared/dashboards.ts";
import { seedAnalyticsFixture } from "./fixture-seed.ts";
import { createInMemoryAnalyticsRepository } from "./in-memory-repository.ts";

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
    const parsedFacet = AnalyticsFacetSchema.safeParse(facet);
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
    expect(pinterest.campaigns[0]?.guildInstalls).toBe(3);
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
  it("accepts the stored write token and rejects an unknown token", async () => {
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
    expect(await repo.validateWriteToken("sjer-red", "sjw_someoneelse")).toBe(
      false,
    );
  });
});
