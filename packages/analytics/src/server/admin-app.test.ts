import { AnalyticsFacetSchema } from "@shepherdjerred/ops-model/facets.ts";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { buildConsoleTelemetryRows } from "#infrastructure/memory/fixture-console-telemetry.ts";
import { seedAnalyticsFixture } from "#infrastructure/memory/fixture-seed.ts";
import { createInMemoryAnalyticsRepository } from "#infrastructure/memory/in-memory-repository.ts";
import { AiReferralsOutputSchema } from "#shared/contract.ts";
import {
  BUILTIN_DASHBOARDS,
  DashboardOutputSchema,
} from "#shared/dashboards.ts";
import { createAdminServer } from "./admin-app.ts";

const TrpcResultEnvelopeSchema = z.object({
  result: z.object({ data: z.unknown() }),
});

async function trpcQuery(
  app: { request: (path: string) => Response | Promise<Response> },
  procedure: string,
  input?: unknown,
): Promise<{ readonly status: number; readonly body: unknown }> {
  const qs =
    input === undefined
      ? ""
      : `?input=${encodeURIComponent(JSON.stringify(input))}`;
  const res = await app.request(`/trpc/${procedure}${qs}`);
  return { status: res.status, body: await res.json() };
}

describe("analytics admin app (HTTP + tRPC)", () => {
  it("serves /healthz, /readyz, /metrics, and all tRPC procedures without leaking write tokens", async () => {
    const repo = createInMemoryAnalyticsRepository();
    await seedAnalyticsFixture(repo);
    const server = createAdminServer({
      consoleCaptureEnabled: () => Promise.resolve(true),
      repo,
      internalToken: "super-secret-internal-token",
    });

    const health = await server.app.request("/healthz");
    expect(health.status).toBe(200);
    const ready = await server.app.request("/readyz");
    expect(ready.status).toBe(200);

    const metricsRes = await server.app.request("/metrics");
    expect(metricsRes.status).toBe(200);
    expect(await metricsRes.text()).toContain("analytics_ingest_events_total");

    const sitesRes = await trpcQuery(server.app, "sites");
    expect(sitesRes.status).toBe(200);
    const serializedSites = JSON.stringify(sitesRes.body);
    expect(serializedSites).toContain("scout-prod");
    expect(serializedSites).not.toContain("writeToken");
    expect(serializedSites).not.toContain("fixture-token");

    const facetRes = await trpcQuery(server.app, "opsFacet");
    expect(facetRes.status).toBe(200);
    const facetEnvelope = TrpcResultEnvelopeSchema.parse(facetRes.body);
    expect(
      AnalyticsFacetSchema.parse(facetEnvelope.result.data).totalPageviews24h,
    ).toBeGreaterThan(0);

    const dashListRes = await trpcQuery(server.app, "dashboardList");
    expect(dashListRes.status).toBe(200);
    const dashListEnvelope = TrpcResultEnvelopeSchema.parse(dashListRes.body);
    expect(
      z.array(z.unknown()).parse(dashListEnvelope.result.data),
    ).toHaveLength(BUILTIN_DASHBOARDS.length);

    const stormRes = await trpcQuery(server.app, "dashboard", {
      id: "storm-product",
      stage: "prod",
    });
    expect(stormRes.status).toBe(200);

    const overviewRes = await trpcQuery(server.app, "overview", {
      days: 7,
      stage: "prod",
    });
    expect(overviewRes.status).toBe(200);

    const aiRes = await trpcQuery(server.app, "aiReferrals", {
      days: 30,
      stage: "prod",
    });
    expect(aiRes.status).toBe(200);
    const aiEnvelope = TrpcResultEnvelopeSchema.parse(aiRes.body);
    const aiData = AiReferralsOutputSchema.parse(aiEnvelope.result.data);
    expect(aiData.summary.pageviews).toBeGreaterThan(0);
    expect(aiData.byProvider.some((p) => p.provider === "chatgpt")).toBe(true);

    const sqlOk = await server.app.request("/trpc/sql", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query: "SELECT site_key, hostname FROM public_sites",
        limit: 5,
      }),
    });
    expect(sqlOk.status).toBe(200);

    const sqlBad = await server.app.request("/trpc/sql", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "DROP TABLE events" }),
    });
    expect(sqlBad.status).toBe(400);
  });

  it("protects /api/v1/internal/pinterest-sync and /api/v1/internal/maintenance with bearer auth", async () => {
    const repo = createInMemoryAnalyticsRepository();
    const server = createAdminServer({
      consoleCaptureEnabled: () => Promise.resolve(true),
      repo,
      internalToken: "test-internal-bearer",
    });

    const unauth = await server.app.request("/api/v1/internal/pinterest-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ entities: [], dailyMetrics: [] }),
    });
    expect(unauth.status).toBe(401);

    const wrongToken = await server.app.request(
      "/api/v1/internal/maintenance",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer wrong-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      },
    );
    expect(wrongToken.status).toBe(401);

    const syncOk = await server.app.request("/api/v1/internal/pinterest-sync", {
      method: "POST",
      headers: {
        Authorization: "Bearer test-internal-bearer",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        entities: [
          {
            entityType: "campaign",
            entityId: "c1",
            name: "Scout Ads",
            status: "ACTIVE",
            utmCampaign: "scout-q4",
          },
        ],
        dailyMetrics: [
          {
            day: "2026-12-05",
            entityType: "campaign",
            entityId: "c1",
            impressions: 500,
            clicks: 20,
            outboundClicks: 15,
            spendMicros: 2_500_000,
            conversions: 1,
          },
        ],
      }),
    });
    expect(syncOk.status).toBe(200);
    expect(await syncOk.json()).toEqual({
      entitiesUpserted: 1,
      metricsUpserted: 1,
    });

    const maintOk = await server.app.request("/api/v1/internal/maintenance", {
      method: "POST",
      headers: {
        Authorization: "Bearer test-internal-bearer",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        monthsAhead: 4,
        retentionMonths: 13,
        rollupDays: 7,
      }),
    });
    expect(maintOk.status).toBe(200);
  });
});

async function loadConsoleLatency(enabled: boolean, seed?: "fast" | "slow") {
  const repo = createInMemoryAnalyticsRepository();
  if (seed !== undefined) {
    await repo.recordConsoleTelemetry(
      buildConsoleTelemetryRows(new Date()).filter(
        ({ event }) => seed === "slow" || event === "console_route_view",
      ),
    );
  }
  const server = createAdminServer({
    repo,
    consoleCaptureEnabled: () => Promise.resolve(enabled),
  });
  const input = encodeURIComponent(
    JSON.stringify({ id: "console-latency", days: 7 }),
  );
  const response = await server.app.request(`/trpc/dashboard?input=${input}`);
  const { result } = z
    .object({ result: z.object({ data: DashboardOutputSchema }) })
    .parse(await response.json());
  const tables = result.data.tiles.filter((tile) => tile.kind === "table");
  return { notice: result.data.notice, tables };
}

describe("analytics console latency dashboard", () => {
  it("tells apart flag off, nothing reported, and all calls fast", async () => {
    const off = await loadConsoleLatency(false);
    expect(off.notice).toContain("turned off");
    const silent = await loadConsoleLatency(true);
    expect(silent.notice).toBeUndefined();
    expect(silent.tables[1]?.emptyMessage).toContain("No console has reported");
    const fast = await loadConsoleLatency(true, "fast");
    expect(fast.tables[1]?.rows).toEqual([]);
    expect(fast.tables[1]?.emptyMessage).toContain(
      "No API call took 500 ms or more, across 48 page views",
    );
  });

  it("separates first loads from navigations and marks small samples", async () => {
    const { tables } = await loadConsoleLatency(true, "slow");
    const home = tables[0]?.rows.filter((row) => row["route"] === "/");
    expect(home?.map((row) => [row["view"], row["note"]]).toSorted()).toEqual([
      ["first load", "small sample"],
      ["navigation", "small sample"],
    ]);
    expect(tables[1]?.rows[0]).toMatchObject({ slow_calls: 24, note: "" });
  });
});

describe("analytics storm discord invites sync", () => {
  it("ingests Storm Discord invite snapshots and surfaces them on storm-product", async () => {
    const repo = createInMemoryAnalyticsRepository();
    const server = createAdminServer({
      consoleCaptureEnabled: () => Promise.resolve(true),
      repo,
      internalToken: "test-internal-bearer",
    });

    const invitesUnauth = await server.app.request(
      "/api/v1/internal/storm-discord-invites",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          capturedAt: "2026-12-06T12:15:00.000Z",
          guildId: "1043751242649829436",
          invites: [],
        }),
      },
    );
    expect(invitesUnauth.status).toBe(401);

    const invitesBody = {
      capturedAt: "2026-12-06T12:15:00.000Z",
      guildId: "1043751242649829436",
      invites: [
        {
          surface: "landing-paid",
          category: "web",
          code: "FvDd92m4Hv",
          uses: 4,
          inviter: "Minecraft",
        },
        {
          surface: "pmc",
          category: "directory",
          code: "kH6TMpzNWu",
          uses: 2,
        },
      ],
    };
    const headers = {
      Authorization: "Bearer test-internal-bearer",
      "Content-Type": "application/json",
    };
    const invitesFirst = await server.app.request(
      "/api/v1/internal/storm-discord-invites",
      { method: "POST", headers, body: JSON.stringify(invitesBody) },
    );
    expect(invitesFirst.status).toBe(200);
    expect(await invitesFirst.json()).toEqual({ inserted: 2, duplicates: 0 });

    const invitesDup = await server.app.request(
      "/api/v1/internal/storm-discord-invites",
      { method: "POST", headers, body: JSON.stringify(invitesBody) },
    );
    expect(invitesDup.status).toBe(200);
    expect(await invitesDup.json()).toEqual({ inserted: 0, duplicates: 2 });

    const invitesNextHour = await server.app.request(
      "/api/v1/internal/storm-discord-invites",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          capturedAt: "2026-12-06T13:15:00.000Z",
          guildId: "1043751242649829436",
          invites: [
            {
              surface: "landing-paid",
              category: "web",
              code: "FvDd92m4Hv",
              uses: 7,
              inviter: "Minecraft",
            },
          ],
        }),
      },
    );
    expect(invitesNextHour.status).toBe(200);

    const dashboard = await repo.getDashboard(
      { id: "storm-product", days: 30, stage: "prod" },
      new Date("2026-12-06T14:00:00.000Z"),
    );
    const tile = dashboard.tiles.find((t) => t.id === "discord_invites");
    expect(tile).toBeDefined();
    expect(tile?.kind).toBe("table");
    if (tile?.kind === "table") {
      expect(tile.rows).toContainEqual({
        surface: "landing-paid",
        category: "web",
        code: "FvDd92m4Hv",
        total_uses: 7,
        period_joins: 3,
        web_clicks: 0,
      });
    }
  });
});
