import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, test } from "vitest";
import type { SeasonalOverviewResponse } from "@shepherdjerred/storm-stats/shared/seasonal-contracts.ts";
import { SEASONAL_API_PATH } from "@shepherdjerred/storm-stats/shared/routes.ts";
import { ViewerRoleContext } from "@shepherdjerred/storm-stats/client/api.ts";
import { SeasonalEventsPanel } from "./seasonal-panels.tsx";

const PLAYER_UUID = "069a79f4-44e9-4726-a5be-fca90e38aaf5";
const TIMESTAMP = "2026-12-15T18:00:00.000Z";

function renderPanel(payload: SeasonalOverviewResponse): string {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(["storm-stats", "public", SEASONAL_API_PATH], {
    kind: "data",
    value: payload,
  });
  try {
    return renderToStaticMarkup(
      <ViewerRoleContext value="public">
        <QueryClientProvider client={client}>
          <SeasonalEventsPanel />
        </QueryClientProvider>
      </ViewerRoleContext>,
    );
  } finally {
    client.clear();
  }
}

describe("SeasonalEventsPanel", () => {
  test("renders clean empty state before any seasonal snapshot arrives", () => {
    const html = renderPanel({ generatedAt: TIMESTAMP, snapshot: null });
    expect(html).toContain("Seasonal Events");
    expect(html).toContain("No seasonal event snapshot has arrived yet.");
  });

  test("renders active and grace-period events, goals, door/hunt totals, leaderboards, and upcoming events", () => {
    const html = renderPanel({
      generatedAt: TIMESTAMP,
      snapshot: {
        capturedAt: TIMESTAMP,
        timeZone: "America/Los_Angeles",
        activeEvents: [
          {
            id: "winterfest",
            title: "Winterfest",
            theme: "snowfall",
            currency: "snowflakes",
            firstDay: "2026-12-01",
            lastDay: "2026-12-31",
            inGracePeriod: false,
            activities: [
              {
                id: "snowball-drive",
                name: "Snowball Drive",
                kind: "goal",
                total: 3500,
                target: 5000,
                participants: 18,
                leaders: [
                  {
                    uuid: PLAYER_UUID,
                    name: "StormKnight",
                    skinHash: null,
                    value: 920,
                  },
                ],
              },
              {
                id: "advent-doors",
                name: "Advent Calendar",
                kind: "doors",
                total: 144,
                target: 24,
                participants: 12,
                leaders: [
                  {
                    uuid: PLAYER_UUID,
                    name: "StormKnight",
                    skinHash: null,
                    value: 15,
                  },
                ],
              },
              {
                id: "present-hunt",
                name: "Present Hunt",
                kind: "hunt",
                total: 84,
                target: 12,
                participants: 9,
                leaders: [
                  {
                    uuid: PLAYER_UUID,
                    name: "StormKnight",
                    skinHash: null,
                    value: 12,
                  },
                ],
              },
            ],
          },
          {
            id: "autumn-harvest",
            title: "Autumn Harvest",
            theme: "harvest",
            currency: "acorns",
            firstDay: "2026-11-01",
            lastDay: "2026-11-30",
            inGracePeriod: true,
            activities: [],
          },
        ],
        upcomingEvents: [
          {
            id: "spring-bloom",
            title: "Spring Bloom",
            firstDay: "2027-03-20",
            lastDay: "2027-04-05",
          },
        ],
      },
    });

    expect(html).toContain("Winterfest");
    expect(html).toContain("Active");
    expect(html).toContain("Grace Period");
    expect(html).toContain("Autumn Harvest");
    expect(html).toContain("Snowball Drive");
    expect(html).toContain("70.0%");
    expect(html).toContain("3,500");
    expect(html).toContain("5,000");
    expect(html).toContain("18 participants");
    expect(html).toContain("Advent Calendar");
    expect(html).toContain("24 doors");
    expect(html).toContain("Present Hunt");
    expect(html).toContain("12 items");
    expect(html).toContain("StormKnight");
    expect(html).toContain("920");
    expect(html).toContain("<strong>15</strong> / 24");
    expect(html).toContain("<strong>12</strong> / 12");
    expect(html).toContain("Upcoming Seasonal Events");
    expect(html).toContain("Spring Bloom");
    expect(html).toContain("America/Los_Angeles");
  });
});
