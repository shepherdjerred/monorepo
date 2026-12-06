import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { createTRPCClient, httpBatchLink } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { renderToString } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { AppRouter } from "#shared/trpc-contract.ts";
import {
  createAppRouter,
  dashboardSearch,
  eventsSearch,
  exploreSearch,
  frictionSearch,
  overviewSearch,
  sqlSearch,
} from "#client/routes.tsx";
import {
  MOCK_FACET,
  MOCK_FRICTION,
  MOCK_FUNNEL,
  MOCK_LIVE_EVENTS,
  MOCK_OVERVIEW,
  MOCK_RETENTION,
  MOCK_SCHEMA,
  MOCK_SESSION,
  MOCK_SITES,
  MOCK_TRENDS,
} from "#client/routes.test-fixtures.ts";
import { TRPCProvider } from "#client/trpc.ts";

function createSeededClient() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const trpcClient = createTRPCClient<AppRouter>({
    links: [httpBatchLink({ url: "http://localhost/trpc" })],
  });
  const proxy = createTRPCOptionsProxy<AppRouter>({
    client: trpcClient,
    queryClient,
  });

  queryClient.setQueryData(proxy.sites.queryKey(), MOCK_SITES);
  queryClient.setQueryData(
    proxy.overview.queryKey({ days: 7, stage: "prod" }),
    MOCK_OVERVIEW,
  );
  queryClient.setQueryData(proxy.opsFacet.queryKey({}), MOCK_FACET);
  queryClient.setQueryData(
    proxy.trends.queryKey({
      days: 7,
      stage: "prod",
      interval: "day",
      timezone: "UTC",
      filters: [],
      series: [
        { event: "$pageview", label: "Pageviews", math: "total", filters: [] },
        { event: null, label: "All Events", math: "total", filters: [] },
      ],
    }),
    MOCK_TRENDS,
  );
  queryClient.setQueryData(
    proxy.trends.queryKey({
      days: 30,
      siteKey: undefined,
      stage: "prod",
      interval: "day",
      timezone: "UTC",
      breakdown: undefined,
      filters: [],
      series: [
        { event: "$pageview", label: "$pageview", math: "total", filters: [] },
      ],
    }),
    MOCK_TRENDS,
  );
  queryClient.setQueryData(
    proxy.funnel.queryKey({
      days: 30,
      siteKey: undefined,
      stage: "prod",
      entityKey: "person",
      windowMinutes: 60 * 24 * 14,
      filters: [],
      steps: [
        { event: "$pageview", label: "Step 1: $pageview", filters: [] },
        {
          event: "get_started_click",
          label: "Step 2: get_started_click",
          filters: [],
        },
        {
          event: "guild_installed",
          label: "Step 3: guild_installed",
          filters: [],
        },
      ],
    }),
    MOCK_FUNNEL,
  );
  queryClient.setQueryData(
    proxy.retention.queryKey({
      days: 30,
      siteKey: undefined,
      stage: "prod",
      cohortEvent: "$pageview",
      returnEvent: null,
      period: "week",
      periods: 6,
      timezone: "UTC",
      firstSeenOnly: false,
      excludeIncompleteFollowingPeriod: false,
      filters: [],
    }),
    MOCK_RETENTION,
  );
  queryClient.setQueryData(
    proxy.schema.queryKey({ days: 90, stage: "prod" }),
    MOCK_SCHEMA,
  );
  queryClient.setQueryData(
    proxy.schema.queryKey({ days: 30, stage: "prod" }),
    MOCK_SCHEMA,
  );
  queryClient.setQueryData(
    proxy.dashboard.queryKey({
      id: "paid-acquisition",
      days: 30,
      siteKey: undefined,
      stage: "prod",
    }),
    {
      id: "paid-acquisition",
      name: "Paid Acquisition (Pinterest Ads)",
      description: "Pinterest spend and Scout install attribution.",
      windowDays: 30,
      generatedAt: "2026-04-10T12:00:00.000Z",
      tiles: [
        {
          id: "paid_summary",
          title: "Pinterest Acquisition Summary",
          description: "Blended spend, clicks, attributed installs, and CPA.",
          kind: "stat",
          items: [
            { label: "Total Spend", value: 148.5, unit: "USD" },
            { label: "Outbound Clicks", value: 420 },
            { label: "Guild Installs", value: 18 },
          ],
        },
        {
          id: "paid_funnel",
          title: "Pinterest Landing Funnel",
          description: "Landing visit to install.",
          kind: "funnel",
          data: MOCK_FUNNEL,
        },
        {
          id: "campaigns",
          title: "Campaign Attribution",
          description: "Spend and cost per install by campaign.",
          kind: "table",
          columns: [
            "name",
            "spendUsd",
            "outboundClicks",
            "guildInstalls",
            "costPerInstallUsd",
          ],
          rows: [
            {
              name: "Scout Spring Pin",
              spendUsd: 148.5,
              outboundClicks: 420,
              guildInstalls: 18,
              costPerInstallUsd: 8.25,
            },
          ],
        },
      ],
    },
  );
  queryClient.setQueryData(
    proxy.friction.queryKey({
      days: 7,
      siteKey: undefined,
      stage: "prod",
      limit: 100,
    }),
    MOCK_FRICTION,
  );
  queryClient.setQueryData(
    proxy.liveEvents.queryKey({
      siteKey: undefined,
      event: "$pageleave",
      stage: "prod",
      limit: 100,
    }),
    { items: [], nextBefore: null },
  );
  queryClient.setQueryData(
    proxy.liveEvents.queryKey({
      siteKey: undefined,
      event: undefined,
      distinctId: undefined,
      stage: "prod",
      limit: 100,
    }),
    MOCK_LIVE_EVENTS,
  );
  queryClient.setQueryData(
    proxy.sessionTimeline.queryKey({ sessionId: "sess-friction-001" }),
    MOCK_SESSION,
  );

  return { queryClient, trpcClient };
}

async function renderRoute(path: string): Promise<string> {
  const { queryClient, trpcClient } = createSeededClient();
  const router = createAppRouter(
    createMemoryHistory({ initialEntries: [path] }),
  );
  await router.load();
  return renderToString(
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <RouterProvider router={router} />
      </TRPCProvider>
    </QueryClientProvider>,
  );
}

describe("analytics console routes", () => {
  test("renders / Overview with KPI strip, sites table, vitals badges, and funnels", async () => {
    const html = await renderRoute("/?days=7");
    expect(html).toContain("ui-shell");
    expect(html).toContain("Overview");
    expect(html).toContain("sjer-red");
    expect(html).toContain("scout.sjer.red");
    expect(html).toContain("Good");
    expect(html).toContain("Poor");
    expect(html).toContain("news.ycombinator.com");
    expect(html).toContain("Scout Onboarding &amp; Delivery");
    expect(html).toContain("Website Metrics");
    expect(html).toContain("Paid Acquisition (Pinterest Ads)");
  });

  test("renders /dashboards/$dashboardId for Paid Acquisition and rejects unknown IDs", async () => {
    const paidHtml = await renderRoute("/dashboards/paid-acquisition?days=30");
    expect(paidHtml).toContain("Paid Acquisition (Pinterest Ads)");
    expect(paidHtml).toContain("$148.50");
    expect(paidHtml).toContain("Scout Spring Pin");
    expect(paidHtml).toContain("$8.25");
    expect(paidHtml).toContain("Landing Pageview");

    const missingHtml = await renderRoute("/dashboards/does-not-exist");
    expect(missingHtml).toContain("Dashboard Not Found");
  });

  test("renders /explore across trends, funnel, and retention tabs", async () => {
    const trendsHtml = await renderRoute("/explore?tab=trends&days=30");
    expect(trendsHtml).toContain("Explore");
    expect(trendsHtml).toContain("Trend Chart");
    expect(trendsHtml).toContain("Series Breakdown");

    const funnelHtml = await renderRoute("/explore?tab=funnel&days=30");
    expect(funnelHtml).toContain("Funnel Conversion");
    expect(funnelHtml).toContain("25%");

    const retentionHtml = await renderRoute("/explore?tab=retention&days=30");
    expect(retentionHtml).toContain("Cohort Retention Matrix");
    expect(retentionHtml).toContain("2026-03-23");
    expect(retentionHtml).toContain("62%");
  });

  test("renders /friction with hotspots, tag/role/track_id badges, and session link", async () => {
    const html = await renderRoute("/friction?days=7");
    expect(html).toContain("UX Friction &amp; Slow Routes");
    expect(html).toContain("cta-pro");
    expect(html).toContain("/pricing");
    expect(html).toContain("/sessions/sess-friction-001");
  });

  test("renders /sessions/$sessionId chronological timeline with offsets and friction target", async () => {
    const html = await renderRoute("/sessions/sess-friction-001");
    expect(html).toContain("Session sess-friction-00");
    expect(html).toContain("Seattle, US");
    expect(html).toContain("+0.0s");
    expect(html).toContain("+4.2s");
    expect(html).toContain("$rageclick");
    expect(html).toContain("68%");
  });

  test("renders /events stream with filters and session links", async () => {
    const html = await renderRoute("/events");
    expect(html).toContain("Live Events");
    expect(html).toContain("guild_installed");
    expect(html).toContain("guild-998877");
    expect(html).toContain("Auto-refresh (10s)");
  });

  test("renders /sql read-only SQL explorer with starter presets", async () => {
    const html = await renderRoute("/sql?preset=pinterest-cpa");
    expect(html).toContain("SQL Explorer");
    expect(html).toContain("Pinterest CPA");
    expect(html).toContain("AI Referrals");
    expect(html).toContain("pinterest_daily_metrics");
    expect(html).toContain("Run query");

    const aiHtml = await renderRoute("/sql?preset=ai-referrals");
    expect(aiHtml).toContain("chatgpt");
  });
});

describe("URL search parameter validation", () => {
  test("drops invalid values and preserves valid Zod-validated params", () => {
    expect(overviewSearch({ days: "30", extra: "drop" })).toEqual({ days: 30 });
    expect(overviewSearch({ days: "999" })).toEqual({ days: undefined });

    expect(dashboardSearch({ days: "90", siteKey: "sjer-red" })).toEqual({
      days: 90,
      siteKey: "sjer-red",
    });
    expect(dashboardSearch({ days: "15", siteKey: "   " })).toEqual({
      days: undefined,
      siteKey: undefined,
    });

    expect(exploreSearch({ tab: "retention", days: "7" })).toEqual({
      tab: "retention",
      days: 7,
      siteKey: undefined,
    });
    expect(exploreSearch({ tab: "invalid" })).toEqual({
      tab: undefined,
      days: undefined,
      siteKey: undefined,
    });

    expect(frictionSearch({ days: "30", siteKey: "scout-web" })).toEqual({
      days: 30,
      siteKey: "scout-web",
    });

    expect(
      eventsSearch({
        siteKey: "scout-web",
        event: "guild_installed",
        guildId: "123",
        stage: "beta",
      }),
    ).toEqual({
      siteKey: "scout-web",
      event: "guild_installed",
      guildId: "123",
      distinctId: undefined,
      stage: "beta",
    });
    expect(eventsSearch({ stage: "invalid-stage" })).toEqual({
      siteKey: undefined,
      event: undefined,
      guildId: undefined,
      distinctId: undefined,
      stage: undefined,
    });

    expect(sqlSearch({ preset: "top-events" })).toEqual({
      preset: "top-events",
    });
  });
});
