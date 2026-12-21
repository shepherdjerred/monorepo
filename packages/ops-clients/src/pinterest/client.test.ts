import { describe, expect, it } from "vitest";
import { makePinterestTestFetch } from "@shepherdjerred/ops-clients/test-support/pinterest-fetch.ts";
import { PinterestClient } from "./client.ts";
import { chunkIds, resolvePinterestDateRange } from "./http.ts";

const testCredentials = {
  mode: "refresh_token" as const,
  clientId: "cid",
  clientSecret: "csecret",
  refreshToken: "rtoken",
};

describe("PinterestClient", () => {
  it("paginates campaigns with repeated entity_statuses params and caches access token", async () => {
    const { fetchImpl, calls } = makePinterestTestFetch([
      () => Response.json({ access_token: "pina_tok", expires_in: 3600 }),
      () =>
        Response.json({
          items: [{ id: "c1", name: "Camp 1", status: "ACTIVE" }],
          bookmark: "page2",
        }),
      () =>
        Response.json({
          items: [{ id: "c2", name: "Camp 2", status: "PAUSED" }],
          bookmark: null,
        }),
    ]);

    const client = new PinterestClient({
      credentials: testCredentials,
      fetchImpl,
    });
    const campaigns = await client.listCampaigns("549768245877");

    expect(campaigns.map((c) => c.id)).toEqual(["c1", "c2"]);
    expect(calls).toHaveLength(3);
    const firstListUrl = new URL(calls[1]?.url ?? "");
    expect(firstListUrl.searchParams.get("entity_statuses")).toBe(
      "ACTIVE,PAUSED,ARCHIVED",
    );
    const secondListUrl = new URL(calls[2]?.url ?? "");
    expect(secondListUrl.searchParams.get("bookmark")).toBe("page2");
  });

  it("chunks analytics IDs and uses sandbox host when sandbox=true", async () => {
    expect(chunkIds(["1", "2", "3"], 2)).toEqual([["1", "2"], ["3"]]);

    const { fetchImpl, calls } = makePinterestTestFetch([
      () => Response.json({ access_token: "pina_sbx", expires_in: 3600 }),
      () =>
        Response.json([
          {
            DATE: "2026-12-19",
            CAMPAIGN_ID: "c1",
            SPEND_IN_MICRO_DOLLAR: 4_500_000,
            IMPRESSION_1: 1200,
            OUTBOUND_CLICK_1: 42,
          },
        ]),
    ]);

    const client = new PinterestClient({
      credentials: testCredentials,
      sandbox: true,
      fetchImpl,
    });
    const rows = await client.getEntityAnalytics(
      "549768245877",
      "campaign",
      ["c1"],
      {
        startDate: "2026-12-15",
        endDate: "2026-12-19",
      },
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]?.SPEND_IN_MICRO_DOLLAR).toBe(4_500_000);
    expect(calls[0]?.url).toBe(
      "https://api-sandbox.pinterest.com/v5/oauth/token",
    );
    expect(calls[1]?.url).toContain(
      "https://api-sandbox.pinterest.com/v5/ad_accounts/549768245877/campaigns/analytics",
    );
  });

  it("creates Pins via image_base64 and handles batch campaign update exceptions", async () => {
    const { fetchImpl, calls } = makePinterestTestFetch([
      () => Response.json({ access_token: "pina_w", expires_in: 3600 }),
      () =>
        Response.json({
          id: "pin-77",
          board_id: "b-1",
          title: "Come play Minecraft",
        }),
      () =>
        Response.json({
          items: [
            {
              data: null,
              exceptions: [{ code: 400, message: "Invalid spend cap" }],
            },
          ],
        }),
    ]);

    const client = new PinterestClient({
      credentials: testCredentials,
      fetchImpl,
    });
    const pin = await client.createPin({
      board_id: "b-1",
      title: "Come play Minecraft",
      link: "https://public.ts-mc.net/the-storm/?utm_source=pinterest",
      media_source: {
        source_type: "image_base64",
        content_type: "image/png",
        data: "iVBORw0KGgo=",
      },
    });
    expect(pin.id).toBe("pin-77");
    expect(calls[1]?.method).toBe("POST");

    await expect(
      client.updateCampaigns("549768245877", [{ id: "c1", status: "ACTIVE" }]),
    ).rejects.toThrow(/Invalid spend cap/);
  });

  it("rejects non-relative paths in requestRaw and validates date ranges", async () => {
    const { fetchImpl } = makePinterestTestFetch([]);
    const client = new PinterestClient({
      credentials: testCredentials,
      fetchImpl,
    });
    await expect(
      client.requestRaw("GET", "https://evil.example/steal"),
    ).rejects.toThrow(/must start with a single/);

    const range = resolvePinterestDateRange({
      since: "7d",
      now: new Date("2026-12-20T12:00:00Z"),
    });
    expect(range).toEqual({
      startDate: "2026-12-14",
      endDate: "2026-12-20",
    });
    expect(() => resolvePinterestDateRange({ since: "120d" })).toThrow(/90d/);
  });

  it("supports direct access_token mode and unwraps targeting_analytics MetricsResponse", async () => {
    const { fetchImpl, calls } = makePinterestTestFetch([
      () =>
        Response.json({
          data: [
            {
              targeting_type: "GENDER",
              targeting_value: "female",
              metrics: {
                SPEND_IN_MICRO_DOLLAR: 12_000_000,
                IMPRESSION_1: 1000,
                REPIN_1: 15,
              },
            },
          ],
        }),
    ]);

    const client = new PinterestClient({
      credentials: { mode: "access_token", accessToken: "pina_direct_tok" },
      fetchImpl,
    });
    const rows = await client.getTargetingAnalytics("549768245877", "account", {
      startDate: "2026-12-01",
      endDate: "2026-12-20",
      targetingTypes: ["GENDER"],
    });

    expect(calls).toHaveLength(1);
    expect(rows).toEqual([
      {
        TARGETING_TYPE: "GENDER",
        TARGETING_VALUE: "female",
        SPEND_IN_MICRO_DOLLAR: 12_000_000,
        IMPRESSION_1: 1000,
        REPIN_1: 15,
      },
    ]);
  });
});
