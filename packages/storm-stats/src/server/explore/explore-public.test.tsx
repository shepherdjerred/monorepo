import { expect, test } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ViewerRoleContext } from "@shepherdjerred/storm-stats/client/api.ts";
import { ExploreView } from "@shepherdjerred/storm-stats/client/views/explore/explore-view.tsx";
import {
  ExploreResponseSchema,
  OverviewActivitySchema,
} from "@shepherdjerred/storm-stats/shared/explore.ts";
import { MinigamesOverviewResponseSchema } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import {
  openSeededTestApps,
  requestJson,
} from "@shepherdjerred/storm-stats/server/test-harness.ts";

test("public routes validate and render all reports and respect the public switch", async () => {
  const { publicApp, store, setPublicEnabled } = openSeededTestApps(
    new Date("2026-12-27T05:00:00Z"),
  );
  const client = new QueryClient();
  try {
    for (const [section, expected] of [
      ["activity", "Activity comparison"],
      ["retention", "Return visits"],
      ["community", "Playing together"],
      ["acquisition", "Existing join addresses"],
    ] as const) {
      const search = "?section=" + section + "&range=30d";
      const path = "/api/v1/explore" + search;
      const value = ExploreResponseSchema.parse(
        await requestJson(publicApp, path),
      );
      client.setQueryData(["storm-stats", "public", path], {
        kind: "data",
        value,
      });
      const html = renderToStaticMarkup(
        <ViewerRoleContext value="public">
          <QueryClientProvider client={client}>
            <ExploreView search={search} />
          </QueryClientProvider>
        </ViewerRoleContext>,
      );
      expect(html).toContain(expected);
      expect(html).toContain("Copy link");
    }
    for (const params of [
      "?board=arena&page=2",
      "?board=survival&order=xp",
      "?board=rwf&matchPage=1",
    ]) {
      const payload = await requestJson(
        publicApp,
        "/api/v1/minigames" + params,
      );
      const data = MinigamesOverviewResponseSchema.parse(payload);
      expect(data.boards?.matches).toBeGreaterThan(0);
    }
    setPublicEnabled(false);
    const disabled = await publicApp.request("/api/v1/explore");
    const unavailable = await publicApp.request("/api/v1/minigames?board=rwf");
    expect(disabled.status).toBe(503);
    expect(unavailable.status).toBe(503);
  } finally {
    client.clear();
    store.close();
  }
});

test("overview offers the same observed totals and daily comparison as Explore, with aggregate cohorts", async () => {
  const { publicApp, store, setPublicEnabled } = openSeededTestApps(
    new Date("2026-12-27T05:00:00Z"),
  );
  try {
    const compare = await requestJson(publicApp, "/api/v1/explore/summary");
    const summary = OverviewActivitySchema.parse(compare);
    const full = ExploreResponseSchema.parse(
      await requestJson(publicApp, "/api/v1/explore?range=7full"),
    );
    expect(summary.current).toEqual(full.current);
    expect(summary.previous).toEqual(full.previous);
    expect(summary.days).toEqual(full.days);
    expect(summary.days).toHaveLength(7);
    expect(summary.current.to).toBe("2026-12-25");
    expect(summary.cohorts.length).toBeLessThanOrEqual(4);
    expect(compare).not.toHaveProperty("rows");
    for (const invalid of [
      "?range=7d&range=90d",
      "?range=7d&from=2026-12-20&to=2026-12-25",
      "?from=2026-10-01",
      "?from=2027-01-01&to=2027-01-02",
      "?platform=java",
    ]) {
      const rejected = await publicApp.request(
        "/api/v1/explore/summary" + invalid,
      );
      expect(rejected.status).toBe(400);
    }
    setPublicEnabled(false);
    const paused = await publicApp.request("/api/v1/explore/summary");
    expect(paused.status).toBe(503);
  } finally {
    store.close();
  }
});
