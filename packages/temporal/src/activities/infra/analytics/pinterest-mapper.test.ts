import { describe, expect, test } from "vitest";
import { PinterestSyncPayloadSchema } from "@shepherdjerred/analytics/shared/ingest-contract.ts";
import {
  buildPinterestSyncPayload,
  buildRollingDateRange,
  chunkIds,
  extractUtmFromUrls,
  mapPinterestDailyMetrics,
  mapPinterestEntities,
  toSpendMicros,
} from "./pinterest-mapper.ts";

describe("pinterest-mapper entity mapping", () => {
  test("extracts utm_campaign and utm_content from valid URLs while ignoring malformed inputs", () => {
    expect(
      extractUtmFromUrls([
        null,
        "not a url",
        "https://scout-for-lol.com/?utm_source=pinterest&utm_campaign=scout-q4&utm_content=pin-1",
      ]),
    ).toEqual({
      utmCampaign: "scout-q4",
      utmContent: "pin-1",
    });
  });

  test("maps campaigns, ad_groups, and ads and propagates ad UTMs to parent entities", () => {
    const entities = mapPinterestEntities({
      campaigns: [
        {
          id: "cmp-1",
          name: "Scout Acquisition",
          status: "ACTIVE",
          objective_type: "CONSIDERATION",
        },
      ],
      adGroups: [
        {
          id: "ag-1",
          campaign_id: "cmp-1",
          name: "League Players US",
          status: "ACTIVE",
        },
      ],
      ads: [
        {
          id: "ad-1",
          ad_group_id: "ag-1",
          campaign_id: "cmp-1",
          name: null,
          status: "ACTIVE",
          destination_url:
            "https://scout-for-lol.com/?utm_source=pinterest&utm_campaign=scout-winter&utm_content=hero-pin",
        },
      ],
    });

    expect(entities).toEqual([
      {
        entityType: "campaign",
        entityId: "cmp-1",
        parentId: null,
        name: "Scout Acquisition",
        status: "ACTIVE",
        objectiveType: "CONSIDERATION",
        utmCampaign: "scout-winter",
        utmContent: null,
      },
      {
        entityType: "ad_group",
        entityId: "ag-1",
        parentId: "cmp-1",
        name: "League Players US",
        status: "ACTIVE",
        utmCampaign: "scout-winter",
        utmContent: null,
      },
      {
        entityType: "ad",
        entityId: "ad-1",
        parentId: "ag-1",
        name: "Ad ad-1",
        status: "ACTIVE",
        utmCampaign: "scout-winter",
        utmContent: "hero-pin",
        metadata: {
          campaignId: "cmp-1",
          destinationUrl:
            "https://scout-for-lol.com/?utm_source=pinterest&utm_campaign=scout-winter&utm_content=hero-pin",
        },
      },
    ]);
  });
});

describe("pinterest-mapper metrics and window helpers", () => {
  test("prefers SPEND_IN_MICRO_DOLLAR and falls back to SPEND_IN_DOLLAR micro-dollar conversion", () => {
    expect(
      toSpendMicros({ SPEND_IN_MICRO_DOLLAR: 1_250_000, SPEND_IN_DOLLAR: 99 }),
    ).toBe(1_250_000);
    expect(toSpendMicros({ SPEND_IN_DOLLAR: 12.345678 })).toBe(12_345_678);
    expect(toSpendMicros({ SPEND_IN_DOLLAR: 0.5 })).toBe(500_000);
    expect(toSpendMicros({})).toBe(0);
    expect(toSpendMicros({ SPEND_IN_MICRO_DOLLAR: -10 })).toBe(0);
  });

  test("maps daily analytics rows across entity types and derives CTR and CPC when omitted", () => {
    const campaignMetrics = mapPinterestDailyMetrics("campaign", [
      {
        DATE: "2026-12-04",
        CAMPAIGN_ID: "cmp-1",
        IMPRESSION_1: 1000,
        IMPRESSION_2: 250,
        CLICKTHROUGH_1: 40,
        CLICKTHROUGH_2: 10,
        OUTBOUND_CLICK_1: 30,
        OUTBOUND_CLICK_2: 5,
        SPEND_IN_MICRO_DOLLAR: 5_000_000,
        TOTAL_CONVERSIONS: 3,
      },
      {
        DATE: "2026-12-05",
        CAMPAIGN_ID: "cmp-2",
        IMPRESSION_1: 200,
        CLICKTHROUGH_1: 10,
        SPEND_IN_DOLLAR: 2.5,
        CTR: 0.05,
        ECPC_IN_MICRO_DOLLAR: 250_000,
      },
      {
        DATE: "invalid-date",
        CAMPAIGN_ID: "cmp-3",
        IMPRESSION_1: 10,
      },
    ]);

    expect(campaignMetrics).toEqual([
      {
        day: "2026-12-04",
        entityType: "campaign",
        entityId: "cmp-1",
        impressions: 1250,
        clicks: 50,
        outboundClicks: 35,
        spendMicros: 5_000_000,
        conversions: 3,
        ctr: 0.04,
        cpcMicros: 100_000,
      },
      {
        day: "2026-12-05",
        entityType: "campaign",
        entityId: "cmp-2",
        impressions: 200,
        clicks: 10,
        outboundClicks: 0,
        spendMicros: 2_500_000,
        conversions: 0,
        ctr: 0.05,
        cpcMicros: 250_000,
      },
    ]);
  });

  test("builds a complete schema-valid PinterestSyncPayload", () => {
    const payload = buildPinterestSyncPayload({
      campaigns: [{ id: "c1", name: "Camp 1", status: "ACTIVE" }],
      adGroups: [
        { id: "ag1", campaign_id: "c1", name: "Group 1", status: "ACTIVE" },
      ],
      ads: [
        {
          id: "a1",
          ad_group_id: "ag1",
          campaign_id: "c1",
          name: "Pin 1",
          status: "ACTIVE",
        },
      ],
      campaignMetrics: [
        {
          DATE: "2026-12-05",
          CAMPAIGN_ID: "c1",
          IMPRESSION_1: 100,
          CLICKTHROUGH_1: 5,
          SPEND_IN_MICRO_DOLLAR: 1_000_000,
        },
      ],
      adGroupMetrics: [
        {
          DATE: "2026-12-05",
          AD_GROUP_ID: "ag1",
          IMPRESSION_1: 100,
          CLICKTHROUGH_1: 5,
          SPEND_IN_MICRO_DOLLAR: 1_000_000,
        },
      ],
      adMetrics: [
        {
          DATE: "2026-12-05",
          AD_ID: "a1",
          IMPRESSION_1: 100,
          CLICKTHROUGH_1: 5,
          SPEND_IN_MICRO_DOLLAR: 1_000_000,
        },
      ],
    });

    expect(PinterestSyncPayloadSchema.parse(payload)).toEqual(payload);
    expect(payload.entities).toHaveLength(3);
    expect(payload.dailyMetrics).toHaveLength(3);
  });

  test("computes a 30-day rolling UTC date window and chunks entity IDs", () => {
    expect(buildRollingDateRange(new Date("2026-12-05T09:00:00Z"), 30)).toEqual(
      {
        startDate: "2026-11-06",
        endDate: "2026-12-05",
      },
    );
    expect(chunkIds(["1", "2", "3", "4", "5"], 2)).toEqual([
      ["1", "2"],
      ["3", "4"],
      ["5"],
    ]);
  });
});
