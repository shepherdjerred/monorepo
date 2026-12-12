import { describe, expect, test } from "vitest";
import { fetchPinterestWarehouseSnapshot } from "./pinterest-client.ts";
import type { AnalyticsFetch } from "./analytics-http.ts";

describe("Pinterest warehouse retrieval", () => {
  test("requests all ad groups using bounded campaign filters", async () => {
    const campaigns = Array.from({ length: 205 }, (_, index) => ({
      id: String(index + 1),
      name: `Campaign ${String(index + 1)}`,
      status: "ACTIVE",
    }));
    const requestedCampaignIds: string[] = [];
    const fetchImpl: AnalyticsFetch = (input) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
      );
      if (url.pathname.endsWith("/campaigns")) {
        return Promise.resolve(Response.json({ items: campaigns }));
      }
      if (url.pathname.endsWith("/ad_groups")) {
        const ids = url.searchParams.getAll("campaign_ids");
        expect(url.searchParams.getAll("entity_statuses")).toEqual([
          "ACTIVE",
          "PAUSED",
          "ARCHIVED",
        ]);
        expect(ids.length).toBeGreaterThan(0);
        expect(ids.length).toBeLessThanOrEqual(100);
        requestedCampaignIds.push(...ids);
        return Promise.resolve(
          Response.json({
            items: ids.map((id) => ({
              id: `group-${id}`,
              campaign_id: id,
              name: `Group ${id}`,
              status: "ACTIVE",
            })),
          }),
        );
      }
      if (url.pathname.endsWith("/ads"))
        return Promise.resolve(Response.json({ items: [] }));
      if (url.pathname.endsWith("/analytics"))
        return Promise.resolve(Response.json([]));
      throw new Error("Unexpected Pinterest endpoint");
    };
    const snapshot = await fetchPinterestWarehouseSnapshot({
      accessToken: "test-token",
      adAccountId: "123",
      startDate: "2026-12-01",
      endDate: "2026-12-02",
      fetchImpl,
      secrets: ["test-token"],
    });
    expect(requestedCampaignIds).toEqual(
      campaigns.map((campaign) => campaign.id),
    );
    expect(snapshot.adGroups).toHaveLength(campaigns.length);
  });
});
