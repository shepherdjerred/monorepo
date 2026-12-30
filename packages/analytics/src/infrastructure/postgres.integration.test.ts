import { AnalyticsFacetSchema } from "@shepherdjerred/ops-model/facets.ts";
import type { OwnedTestDatabaseHandle } from "@shepherdjerred/test-postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { normalizeNativeEvent } from "#domain/normalize.ts";
import type { PrismaDatabaseHandle } from "#infrastructure/prisma/prisma-repository.ts";
import { createMigratedTestDatabase } from "./postgres-test-database.ts";
import type { AnalyticsRepository } from "#infrastructure/repository.ts";
import { BUILTIN_DASHBOARDS } from "#shared/dashboards.ts";
import {
  makeFixtureEvent,
  stormOwnerAndHumanSessions,
} from "#infrastructure/memory/fixture-web-events.ts";

const FIXED_NOW = new Date("2026-12-05T18:00:00.000Z");
const normalizeEvent = (raw: Parameters<typeof normalizeNativeEvent>[0]) =>
  normalizeNativeEvent(raw, { now: FIXED_NOW });

let dbHandle: OwnedTestDatabaseHandle | undefined;
let pgHandle: PrismaDatabaseHandle | undefined;
let repo: AnalyticsRepository | undefined;

beforeAll(async () => {
  const migrated = await createMigratedTestDatabase();
  dbHandle = migrated.dbHandle;
  pgHandle = migrated.pgHandle;
  repo = migrated.repo;
});

afterAll(async () => {
  if (repo !== undefined) await repo.close();
  if (dbHandle !== undefined) await dbHandle.drop();
});

function requireRepo(): {
  readonly r: AnalyticsRepository;
  readonly pg: PrismaDatabaseHandle;
} {
  if (repo === undefined || pgHandle === undefined) {
    throw new Error("Repository not initialized");
  }
  return { r: repo, pg: pgHandle };
}

describe("analytics PostgreSQL 18 — partitions, dedupe, and $identify merge", () => {
  it("creates monthly partitions, seeds sites, deduplicates insertIds, and retroactively merges $identify into funnels", async () => {
    const { r, pg } = requireRepo();
    expect(await r.ping()).toBe(true);

    const partRes = await pg.pool.query<{ relname: string }>(
      `SELECT child.relname
       FROM pg_inherits
       INNER JOIN pg_class parent ON pg_inherits.inhparent = parent.oid
       INNER JOIN pg_class child ON pg_inherits.inhrelid = child.oid
       WHERE parent.relname = 'events'`,
    );
    expect(partRes.rows.length).toBeGreaterThanOrEqual(5);
    expect(await r.ensurePartitions(4)).toBe(0);

    const seeded = await r.seedSites([
      {
        siteKey: "scout-prod",
        hostname: "scout-for-lol.com",
        aliases: [],
        writeToken: "secret-scout-token",
      },
      {
        siteKey: "ts-mc",
        hostname: "ts-mc.net",
        aliases: [],
        writeToken: "secret-tsmc-token",
      },
      {
        siteKey: "streambot",
        hostname: "streambot.sjer.red",
        aliases: [],
        writeToken: "secret-sb-token",
      },
    ]);
    expect(seeded).toBe(3);

    const initial = [
      normalizeEvent({
        event: "$pageview",
        distinctId: "anon_visitor_1",
        sessionId: "sess_pg_1",
        insertId: "dedupe_pv_1",
        timestamp: "2026-12-05T16:00:00.000Z",
        siteKey: "scout-prod",
        host: "scout-for-lol.com",
        pathname: "/pricing",
        referrerDomain: "pinterest.com",
        utmSource: "pinterest",
        utmCampaign: "scout-q4",
        dwellMs: 22_000,
        maxScrollPct: 80,
      }),
      normalizeEvent({
        event: "get_started_click",
        distinctId: "anon_visitor_1",
        sessionId: "sess_pg_1",
        insertId: "dedupe_cta_1",
        timestamp: "2026-12-05T16:05:00.000Z",
        siteKey: "scout-prod",
        host: "scout-for-lol.com",
        pathname: "/pricing",
        utmSource: "pinterest",
        utmCampaign: "scout-q4",
      }),
      normalizeEvent({
        event: "$rageclick",
        distinctId: "anon_visitor_1",
        sessionId: "sess_pg_1",
        insertId: "dedupe_rage_1",
        timestamp: "2026-12-05T16:04:00.000Z",
        siteKey: "scout-prod",
        host: "scout-for-lol.com",
        pathname: "/pricing",
        properties: { selector: "button.install-btn", text: "must-strip" },
      }),
      normalizeEvent({
        event: "$web_vitals",
        distinctId: "anon_visitor_1",
        sessionId: "sess_pg_1",
        insertId: "dedupe_wv_1",
        timestamp: "2026-12-05T16:00:05.000Z",
        siteKey: "scout-prod",
        host: "scout-for-lol.com",
        lcpMs: 1250,
        inpMs: 64,
        cls: 0.02,
      }),
    ].flatMap((res) => (res.status === "accepted" ? [res.event] : []));

    expect(await r.ingestEvents(initial, [])).toEqual({
      inserted: 4,
      duplicates: 0,
    });
    expect(await r.ingestEvents(initial, [])).toEqual({
      inserted: 0,
      duplicates: 4,
    });

    const identifyNorm = normalizeEvent({
      event: "$identify",
      distinct_id: "discord_user_1",
      timestamp: "2026-12-05T16:10:00.000Z",
      properties: {
        $anon_distinct_id: "anon_visitor_1",
        $insert_id: "dedupe_ident_1",
        site_key: "scout-prod",
        $set: { tier: "pro" },
      },
    });
    const installNorm = normalizeEvent({
      event: "guild_installed",
      distinct_id: "discord_user_1",
      timestamp: "2026-12-05T16:10:00.000Z",
      properties: {
        $insert_id: "dedupe_inst_1",
        site_key: "scout-prod",
        source: "discord",
        guild_id: "guild_9001",
        utm_source: "pinterest",
        utm_campaign: "scout-q4",
      },
    });
    if (
      identifyNorm.status !== "accepted" ||
      installNorm.status !== "accepted"
    ) {
      throw new Error("Expected accepted events");
    }

    await r.ingestEvents(
      [identifyNorm.event, installNorm.event],
      identifyNorm.personAction === null ? [] : [identifyNorm.personAction],
    );

    const funnel = await r.getFunnel(
      {
        days: 7,
        stage: "prod",
        entityKey: "person",
        windowMinutes: 60,
        filters: [],
        steps: [
          { event: "$pageview", label: "Landing", filters: [] },
          { event: "get_started_click", label: "CTA", filters: [] },
          { event: "guild_installed", label: "Installed", filters: [] },
        ],
      },
      FIXED_NOW,
    );
    expect(funnel.steps.map((s) => s.count)).toEqual([1, 1, 1]);
    expect(funnel.overallConversionRate).toBe(1);
    expect(funnel.steps[1]?.medianSecondsFromPrevious).toBe(300);
  });
});

describe("analytics PostgreSQL 18 — friction hotspots", () => {
  it("names the element from its tag, role, and track ID, and never invents a path", async () => {
    const { r } = requireRepo();
    const events = [
      {
        $current_url: "https://friction.example/map",
        $pathname: "/map",
        tag: "span",
        role: "button",
        track_id: "zoom-in",
      },
      {
        $current_url: "https://friction.example/map",
        $pathname: "/map",
        tag: "p",
      },
      // Recorded before the client sent the page.
      { tag: "td" },
      {},
    ].map((properties, index) =>
      normalizeEvent({
        event: "$rageclick",
        distinctId: "friction_visitor",
        sessionId: "sess_friction",
        insertId: `friction_${String(index)}`,
        timestamp: `2026-12-05T15:0${String(index)}:00.000Z`,
        siteKey: "friction-site",
        properties,
      }),
    );
    await r.ingestEvents(
      events.flatMap((res) => (res.status === "accepted" ? [res.event] : [])),
      [],
    );

    const { hotspots } = await r.getFriction(
      { siteKey: "friction-site", days: 7, stage: "prod", limit: 10 },
      FIXED_NOW,
    );
    expect(
      hotspots.map(({ host, pathname, selector }) => ({
        host,
        pathname,
        selector,
      })),
    ).toEqual([
      { host: "friction-site", pathname: "(unknown)", selector: "(unknown)" },
      { host: "friction-site", pathname: "(unknown)", selector: "td" },
      { host: "friction.example", pathname: "/map", selector: "p" },
      {
        host: "friction.example",
        pathname: "/map",
        selector: 'span[role="button"][data-track="zoom-in"]',
      },
    ]);
  });
});

describe("analytics PostgreSQL 18 — Pacific retention, attribution, dashboards, and SQL sandbox", () => {
  it("computes Storm Pacific-midnight Monday cohorts, Pinterest attribution, dashboards, friction, timeline, and enforces analytics_ro sandbox", async () => {
    const { r, pg } = requireRepo();
    const stormEvents = [
      normalizeEvent({
        event: "storm_session_started",
        distinct_id: "mc_alice",
        timestamp: "2026-11-17T01:00:00.000Z",
        properties: {
          $insert_id: "st_1",
          site_key: "ts-mc",
          source: "minecraft",
          stage: "prod",
          session_id: "st_sess_a1",
          first_seen_at: "2026-11-17T01:00:00.000Z",
        },
      }),
      normalizeEvent({
        event: "storm_playtime_recorded",
        distinct_id: "mc_alice",
        timestamp: "2026-11-17T01:30:00.000Z",
        properties: {
          $insert_id: "st_2",
          site_key: "ts-mc",
          source: "minecraft",
          stage: "prod",
          session_id: "st_sess_a1",
          mode: "survival",
          connected_ms: 1_800_000,
          active_ms: 1_500_000,
          first_seen_at: "2026-11-17T01:00:00.000Z",
        },
      }),
      normalizeEvent({
        event: "storm_session_ended",
        distinct_id: "mc_alice",
        timestamp: "2026-11-17T01:30:01.000Z",
        properties: {
          $insert_id: "st_3",
          site_key: "ts-mc",
          source: "minecraft",
          stage: "prod",
          session_id: "st_sess_a1",
          connected_ms: 1_800_000,
          active_ms: 1_500_000,
          first_seen_at: "2026-11-17T01:00:00.000Z",
        },
      }),
      normalizeEvent({
        event: "storm_session_started",
        distinct_id: "mc_alice",
        timestamp: "2026-11-24T01:00:00.000Z",
        properties: {
          $insert_id: "st_4",
          site_key: "ts-mc",
          source: "minecraft",
          stage: "prod",
          session_id: "st_sess_a2",
          first_seen_at: "2026-11-17T01:00:00.000Z",
        },
      }),
      normalizeEvent({
        event: "storm_session_started",
        distinct_id: "mc_bob",
        timestamp: "2026-11-17T02:00:00.000Z",
        properties: {
          $insert_id: "st_5",
          site_key: "ts-mc",
          source: "minecraft",
          stage: "prod",
          session_id: "st_sess_b1",
          first_seen_at: "2026-11-17T02:00:00.000Z",
        },
      }),
    ].flatMap((res) => (res.status === "accepted" ? [res.event] : []));

    await r.ingestEvents(stormEvents, []);

    const retention = await r.getRetention(
      {
        days: 60,
        siteKey: "ts-mc",
        source: "minecraft",
        stage: "prod",
        cohortEvent: "storm_session_started",
        returnEvent: null,
        period: "week",
        periods: 3,
        timezone: "America/Los_Angeles",
        firstSeenOnly: true,
        excludeIncompleteFollowingPeriod: true,
        filters: [],
      },
      FIXED_NOW,
    );
    expect(retention.cohorts).toEqual([
      {
        cohortStart: "2026-11-16",
        cohortSize: 2,
        counts: [2, 1, 0],
        rates: [1, 0.5, 0],
      },
    ]);

    const retentionIncludingIncomplete = await r.getRetention(
      {
        days: 60,
        siteKey: "ts-mc",
        source: "minecraft",
        stage: "prod",
        cohortEvent: "storm_session_started",
        returnEvent: null,
        period: "week",
        periods: 3,
        timezone: "America/Los_Angeles",
        firstSeenOnly: true,
        excludeIncompleteFollowingPeriod: false,
        filters: [],
      },
      FIXED_NOW,
    );
    expect(retentionIncludingIncomplete.cohorts.length).toBeGreaterThanOrEqual(
      1,
    );

    await r.upsertPinterestSync({
      entities: [
        {
          entityType: "campaign",
          entityId: "pin_c1",
          name: "Scout Q4",
          status: "ACTIVE",
          utmCampaign: "scout-q4",
        },
      ],
      dailyMetrics: [
        {
          day: "2026-12-05",
          entityType: "campaign",
          entityId: "pin_c1",
          impressions: 2000,
          clicks: 80,
          outboundClicks: 60,
          spendMicros: 10_000_000,
          conversions: 1,
        },
      ],
    });

    const pinterest = await r.getPinterestAttribution({ days: 30 }, FIXED_NOW);
    expect(pinterest.installAttributionAvailable).toBe(false);
    expect(pinterest.campaigns[0]?.costPerInstallUsd).toBeNull();

    const friction = await r.getFriction(
      { siteKey: "scout-prod", days: 7, stage: "prod", limit: 10 },
      FIXED_NOW,
    );
    expect(friction.totals.rageclicks).toBe(1);

    const timeline = await r.getSessionTimeline({ sessionId: "sess_pg_1" });
    expect(timeline?.events).toHaveLength(4);

    const facet = await r.getOpsFacet(undefined, FIXED_NOW);
    expect(AnalyticsFacetSchema.safeParse(facet).success).toBe(true);
    expect(facet.totalPageviews24h).toBe(1);

    expect(await r.refreshDailyRollups(7, FIXED_NOW)).toBeGreaterThanOrEqual(1);

    for (const dashMeta of BUILTIN_DASHBOARDS) {
      const dash = await r.getDashboard(
        { id: dashMeta.id, stage: "prod" },
        FIXED_NOW,
      );
      expect(dash.tiles).toHaveLength(dashMeta.tileCount);
    }

    const safeSql = await r.executeReadOnlySql({
      query:
        "SELECT site_key, hostname FROM public_sites ORDER BY site_key ASC",
      limit: 2,
    });
    expect(safeSql.rowCount).toBe(2);
    expect(safeSql.truncated).toBe(true);

    await expect(
      r.executeReadOnlySql({ query: "SELECT * FROM sites", limit: 10 }),
    ).rejects.toThrow(/permission denied/iu);

    await expect(
      r.executeReadOnlySql({ query: "DELETE FROM events", limit: 10 }),
    ).rejects.toThrow(/Only read-only SELECT or WITH/iu);

    const beforeEventsCount = await pg.pool.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM events",
    );
    const eventCountBefore = Number(beforeEventsCount.rows[0]?.count ?? 0);
    expect(eventCountBefore).toBeGreaterThan(0);

    await expect(
      r.executeReadOnlySql({
        query: String.raw`SELECT E'\''); COMMIT; DELETE FROM events; --'`,
        limit: 10,
      }),
    ).rejects.toThrow(/Multiple SQL statements/iu);

    const afterEventsCount = await pg.pool.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM events",
    );
    expect(Number(afterEventsCount.rows[0]?.count ?? 0)).toBe(eventCountBefore);
  });
});

function buildPgAiReferralEvents() {
  return [
    normalizeEvent({
      event: "$pageview",
      distinctId: "pg_ai_1",
      sessionId: "pg_ai_s1",
      insertId: "pg_ai_1",
      timestamp: "2026-12-05T14:00:00.000Z",
      siteKey: "sjer-red",
      host: "sjer.red",
      pathname: "/blog/homelab",
      properties: { $referrer_domain: "WWW.ChatGPT.com" },
    }),
    normalizeEvent({
      event: "$pageview",
      distinctId: "pg_ai_2",
      sessionId: "pg_ai_s2",
      insertId: "pg_ai_2",
      timestamp: "2026-12-05T15:00:00.000Z",
      siteKey: "sjer-red",
      host: "sjer.red",
      pathname: "/blog/homelab",
      utmSource: "chatgpt.com",
    }),
    normalizeEvent({
      event: "$pageview",
      distinctId: "pg_ai_3",
      sessionId: "pg_ai_s3",
      insertId: "pg_ai_3",
      timestamp: "2026-12-04T15:00:00.000Z",
      siteKey: "sjer-red",
      host: "sjer.red",
      pathname: "/blog/homelab",
      referrerDomain: "chatgpt.com",
      utmSource: "chatgpt",
    }),
    normalizeEvent({
      event: "$pageview",
      distinctId: "pg_ai_4",
      sessionId: "pg_ai_s4",
      insertId: "pg_ai_4",
      timestamp: "2026-12-04T16:00:00.000Z",
      siteKey: "sjer-red",
      host: "sjer.red",
      pathname: "/blog/search",
      referrerDomain: "docs.perplexity.ai",
    }),
    normalizeEvent({
      event: "$pageview",
      distinctId: "pg_ai_5",
      sessionId: "pg_ai_s5",
      insertId: "pg_ai_5",
      timestamp: "2026-12-04T17:00:00.000Z",
      siteKey: "sjer-red",
      host: "sjer.red",
      pathname: "/blog/ai",
      referrerDomain: "gemini.google.com",
    }),
    normalizeEvent({
      event: "$pageview",
      distinctId: "pg_ai_6",
      sessionId: "pg_ai_s6",
      insertId: "pg_ai_6",
      timestamp: "2026-12-04T17:30:00.000Z",
      siteKey: "sjer-red",
      host: "sjer.red",
      pathname: "/blog/ai",
      referrerDomain: "www.google.com",
      utmSource: " Gemini ",
    }),
    normalizeEvent({
      event: "$pageview",
      distinctId: "pg_organic_1",
      sessionId: "pg_org_s1",
      insertId: "pg_org_1",
      timestamp: "2026-12-04T18:00:00.000Z",
      siteKey: "sjer-red",
      host: "sjer.red",
      pathname: "/blog/ai",
      referrerDomain: "www.google.com",
    }),
    normalizeEvent({
      event: "$pageview",
      distinctId: "pg_spoof_1",
      sessionId: "pg_spoof_s1",
      insertId: "pg_spoof_1",
      timestamp: "2026-12-04T19:00:00.000Z",
      siteKey: "sjer-red",
      host: "sjer.red",
      pathname: "/",
      referrerDomain: "notchatgpt.com",
    }),
  ].flatMap((res) => (res.status === "accepted" ? [res.event] : []));
}

describe("analytics PostgreSQL 18 — AI referral attribution", () => {
  it("attributes AI referrals across referrer_domain and utm_source and excludes gemini.google.com from organic SEO", async () => {
    const { r } = requireRepo();
    await r.seedSites([
      {
        siteKey: "sjer-red",
        hostname: "sjer.red",
        aliases: [],
        writeToken: "secret-sjer-token",
      },
    ]);

    const aiEvents = buildPgAiReferralEvents();
    expect(aiEvents).toHaveLength(8);
    await r.ingestEvents(aiEvents, []);

    const ai = await r.getAiReferrals(
      { days: 7, siteKey: "sjer-red", stage: "prod", limit: 10 },
      FIXED_NOW,
    );
    expect(ai.windowDays).toBe(7);
    expect(ai.summary.pageviews).toBe(6);
    expect(ai.summary.uniqueVisitors).toBe(6);
    expect(ai.summary.sessions).toBe(6);
    expect(ai.summary.totalPageviews).toBe(8);
    expect(ai.summary.sharePercent).toBe(75);
    expect(ai.byProvider).toEqual([
      {
        provider: "chatgpt",
        label: "ChatGPT",
        pageviews: 3,
        uniqueVisitors: 3,
        sessions: 3,
        matchedByReferrer: 2,
        matchedByUtm: 2,
      },
      {
        provider: "gemini",
        label: "Gemini",
        pageviews: 2,
        uniqueVisitors: 2,
        sessions: 2,
        matchedByReferrer: 1,
        matchedByUtm: 1,
      },
      {
        provider: "perplexity",
        label: "Perplexity",
        pageviews: 1,
        uniqueVisitors: 1,
        sessions: 1,
        matchedByReferrer: 1,
        matchedByUtm: 0,
      },
    ]);
    expect(ai.bySite).toEqual([
      {
        siteKey: "sjer-red",
        pageviews: 6,
        uniqueVisitors: 6,
        sessions: 6,
        topProvider: "chatgpt",
      },
    ]);
    expect(ai.topLandingPages[0]).toEqual({
      siteKey: "sjer-red",
      host: "sjer.red",
      pathname: "/blog/homelab",
      provider: "chatgpt",
      pageviews: 3,
      uniqueVisitors: 3,
    });
    expect(ai.daily).toHaveLength(7);
    expect(ai.daily.at(-1)).toEqual({
      day: "2026-12-05",
      pageviews: 2,
      uniqueVisitors: 2,
    });
    expect(ai.daily.at(-2)).toEqual({
      day: "2026-12-04",
      pageviews: 4,
      uniqueVisitors: 4,
    });

    const dash = await r.getDashboard(
      { id: "website-metrics", days: 7, siteKey: "sjer-red", stage: "prod" },
      FIXED_NOW,
    );
    const organicTile = dash.tiles.find((t) => t.id === "organic_seo_visitors");
    expect(organicTile?.kind).toBe("trend");
    if (organicTile?.kind === "trend") {
      expect(organicTile.data.series[0]?.total).toBe(1);
    }
    const aiTile = dash.tiles.find((t) => t.id === "ai_referrals");
    expect(aiTile?.kind).toBe("table");
    if (aiTile?.kind === "table") {
      expect(aiTile.rows).toHaveLength(3);
    }
  });
});

describe("analytics PostgreSQL 18 — Pinterest traffic", () => {
  it("counts only matching self-reported versioned Scout install events", async () => {
    const { r } = requireRepo();
    const before = await r.getPinterestAttribution({ days: 1 }, FIXED_NOW);
    const base = {
      occurredAt: FIXED_NOW,
      siteKey: "scout-prod",
      event: "guild_install_attributed",
      source: "scout-backend",
      utmSource: "pinterest",
      utmCampaign: "prospective-test",
      properties: { pinterest_attribution_version: 1 },
    };
    await r.ingestEvents(
      [
        makeFixtureEvent({ ...base, distinctId: "pin-versioned" }),
        makeFixtureEvent({ ...base, distinctId: "pin-legacy", properties: {} }),
        makeFixtureEvent({ ...base, distinctId: "pin-web", source: "web" }),
      ],
      [],
    );
    const result = await r.getPinterestAttribution({ days: 1 }, FIXED_NOW);
    expect(result.installAttributionAvailable).toBe(false);
    expect(result.summary.blendedCpiUsd).toBeNull();
    expect(result.observedScoutPinterestInstalls?.total).toBe(
      (before.observedScoutPinterestInstalls?.total ?? 0) + 1,
    );
  });
  it("counts mixed-case Pinterest traffic without campaign mappings and excludes other sources", async () => {
    const { r } = requireRepo();
    await r.seedSites([
      {
        siteKey: "pin-test",
        hostname: "pin-test.example",
        aliases: [],
        writeToken: "test-token",
      },
    ]);
    const base = {
      occurredAt: FIXED_NOW,
      siteKey: "pin-test",
      event: "$pageview",
    };
    await r.ingestEvents(
      [
        makeFixtureEvent({
          ...base,
          distinctId: "pin-mixed",
          sessionId: "pin-mixed",
          utmSource: "Pinterest",
        }),
        makeFixtureEvent({
          ...base,
          distinctId: "not-pin",
          sessionId: "not-pin",
          utmSource: "google",
          utmCampaign: "scout-q4",
        }),
      ],
      [],
    );
    const result = await r.getPinterestAttribution(
      { days: 1, siteKey: "pin-test" },
      FIXED_NOW,
    );
    expect(result.summary.sessions).toBe(1);
    expect(result.adMetricsScope).toBe("account");
    expect(result.trafficSiteKey).toBe("pin-test");
    expect(result.daily[0]?.sessions).toBe(1);
    expect(
      result.campaigns.find((campaign) => campaign.entityId === "pin_c1")
        ?.sessions,
    ).toBe(0);
    expect(result.installAttributionAvailable).toBe(false);
    const mapped = await r.getPinterestAttribution(
      { days: 1, siteKey: "pin-test", campaignId: "pin_c1" },
      FIXED_NOW,
    );
    expect(mapped.summary.sessions).toBe(0);
    expect(mapped.adMetricsScope).toBe("campaign");
  });
});

describe("analytics PostgreSQL 18 — Storm owner exclusion (SJ-301)", () => {
  it("adds only the human to the retention tile, active players, and the ops player funnel", async () => {
    const { r } = requireRepo();
    const read = async () => {
      const dash = await r.getDashboard(
        { id: "storm-product", days: 90, stage: "prod" },
        FIXED_NOW,
      );
      const tile = dash.tiles.find((t) => t.id === "retention");
      const facet = await r.getOpsFacet(undefined, FIXED_NOW);
      const stats = await r.getStormProductStats(90, "prod", FIXED_NOW);
      return {
        cohort:
          tile?.kind === "retention"
            ? (tile.data.cohorts.find((c) => c.cohortStart === "2026-11-02")
                ?.cohortSize ?? 0)
            : null,
        daily: stats.activePlayers.dailyPlayers,
        funnel: facet.funnels
          .find((f) => f.id === "storm")
          ?.steps.find((s) => s.label === "Session Started")?.count7d,
      };
    };
    const before = await read();
    await r.ingestEvents(
      stormOwnerAndHumanSessions(new Date("2026-11-03T20:00:00Z"), FIXED_NOW),
      [],
    );
    expect(await read()).toEqual({
      cohort: 1,
      daily: before.daily + 1,
      funnel: (before.funnel ?? 0) + 1,
    });
  });
});
