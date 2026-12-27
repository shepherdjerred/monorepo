import { describe, expect, test } from "vitest";
import { landingTotals } from "./web-funnel.ts";
import { startStormStatsServer } from "@shepherdjerred/storm-stats/server/index.ts";
import { loadStormStatsBootstrap } from "@shepherdjerred/storm-stats/server/config.ts";

describe("Stats service boundaries", () => {
  test("web totals are independent, bounded and preserve missing days", async () => {
    let requestPath = "";
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        requestPath = new URL(req.url).pathname + new URL(req.url).search;
        return Response.json({
          days: [
            { day: "2026-03-04", visits: 6, copies: 2 },
            { day: "2026-03-05", visits: 20, copies: 0 },
          ],
        });
      },
    });
    try {
      const period = {
        from: "2026-03-04",
        to: "2026-03-05",
        today: "2026-03-06",
      };
      expect(await landingTotals(server.url.origin, period)).toEqual({
        visits: 26,
        copies: 2,
        coverage: "complete",
      });
      expect(requestPath).toBe("/storm/landing-days");
      expect(
        await landingTotals(server.url.origin, {
          ...period,
          from: "2026-03-03",
        }),
      ).toMatchObject({ coverage: "partial" });
      expect(
        await landingTotals(server.url.origin, {
          ...period,
          from: "2026-03-06",
          to: "2026-03-06",
        }),
      ).toMatchObject({ visits: null, copies: null, coverage: "unavailable" });
    } finally {
      await server.stop(true);
    }
  });
  test("forum-only social route is absent from both main listeners", async () => {
    expect(() =>
      loadStormStatsBootstrap({
        STORM_STATS_ADMIN_PORT: "7421",
        STORM_STATS_OWNER_PORT: "7421",
      }),
    ).toThrow(/must differ/u);
    const server = await startStormStatsServer({
      port: 0,
      hostname: "127.0.0.1",
      env: {
        STORM_STATS_ADMIN_PORT: "0",
        STORM_STATS_OWNER_PORT: "0",
        STORM_STATS_PUBLIC_ENABLED: "true",
      },
    });
    try {
      for (const port of [server.port, server.adminPort, server.ownerPort]) {
        const res = await fetch(
          "http://127.0.0.1:" + String(port) + "/api/owner/social/bad-uuid",
        );
        expect(res.status).toBe(port === server.ownerPort ? 400 : 404);
      }
    } finally {
      await server.stop(true);
    }
  });
});
