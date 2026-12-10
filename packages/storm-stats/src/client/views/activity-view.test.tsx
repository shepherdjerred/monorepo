import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, test } from "vitest";
import {
  NEW_PLAYER_JOURNEY_STEP_KEYS,
  type NewPlayerJourney,
  type NewPlayerJourneyStep,
  type NewPlayerJourneyWindow,
  type OnlineActivityResponse,
} from "@shepherdjerred/storm-stats/shared/activity-contract.ts";
import { ViewerRoleContext } from "@shepherdjerred/storm-stats/client/api.ts";
import { ActivityView } from "./activity-view.tsx";
import { NewPlayerJourneyPanel } from "./new-player-journey-panel.tsx";

const TIMESTAMP = "2026-11-22T20:00:00.000Z";

function step(
  key: NewPlayerJourneyStep["key"],
  overrides: Partial<NewPlayerJourneyStep> = {},
): NewPlayerJourneyStep {
  return {
    key,
    label: key === "leftSpawn" ? "Left Spawn Town" : `Step ${key}`,
    basis: key === "leftSpawn" ? "journeyTracking" : "cohort",
    reached: 4,
    eligible: 5,
    percent: 80,
    ...overrides,
  };
}

function journeyWindow(
  window: NewPlayerJourneyWindow["window"],
  cohortSize: number,
): NewPlayerJourneyWindow {
  return {
    window,
    sinceDay: window === "all" ? null : "2026-10-24",
    cohortSize,
    steps: NEW_PLAYER_JOURNEY_STEP_KEYS.map((key) =>
      key === "leftSpawn"
        ? step(key, { reached: 3, eligible: 4, percent: 75 })
        : key === "diamonds"
          ? step(key, {
              label: "Got diamonds",
              basis: "resources",
              reached: 1,
              eligible: 4,
              percent: 25,
            })
          : step(key, {
              reached: cohortSize,
              eligible: cohortSize,
              percent: 100,
            }),
    ),
    blocksMined: { players: 5, median: 8572, p75: 12_578.5 },
    blocksPlaced: { players: 5, median: 6100, p75: 9000 },
    interactions: { players: 4, median: 210, p75: 311.5 },
  };
}

const JOURNEY: NewPlayerJourney = {
  journeyTrackedSince: "2026-10-08T20:00:00.000Z",
  windows: [
    journeyWindow("30d", 5),
    journeyWindow("90d", 27),
    journeyWindow("all", 28),
  ],
};

const ACTIVITY_FIXTURE: OnlineActivityResponse = {
  generatedAt: TIMESTAMP,
  timeZone: "America/Los_Angeles",
  dailySeries180d: [],
  punchcard: [],
  calendar730d: [],
  playerbaseGroups: {
    regular: 6,
    active: 7,
    irregular: 7,
    inactive: 8,
    total: 28,
  },
  retentionCohorts: [],
  firstSessionEngagement: {
    completedFirstSessions: 20,
    meanActiveMinutes: 32,
    reachedTenActiveMinutes: 15,
    tenMinutePercent: 75,
  },
  newPlayerJourney: JOURNEY,
};

function renderActivity(payload: OnlineActivityResponse): string {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(["storm-stats", "public", "/api/v1/trends"], {
    kind: "data",
    value: payload,
  });
  try {
    return renderToStaticMarkup(
      <ViewerRoleContext value="public">
        <QueryClientProvider client={client}>
          <ActivityView />
        </QueryClientProvider>
      </ViewerRoleContext>,
    );
  } finally {
    client.clear();
  }
}

describe("new player journey panel", () => {
  test("ActivityView renders the journey panel with toggle, tiles, and labelled reach rows", () => {
    const html = renderActivity(ACTIVITY_FIXTURE);
    expect(html).toContain("New Player Journey");
    expect(html).toContain('aria-label="New player journey cohort window"');
    expect(html).toMatch(/aria-pressed="true"[^>]*>Last 30 days</u);
    expect(html).toMatch(/aria-pressed="false"[^>]*>Last 90 days</u);
    expect(html).toMatch(/aria-pressed="false"[^>]*>All time</u);
    expect(html).toContain("New-player milestones reached (last 30 days)");
    expect(html).toContain("<strong>5 new players</strong>");
    expect(html).toContain("Median Blocks Mined");
    expect(html).toContain("8,572");
    expect(html).toContain("12,579");
    expect(html).toContain("Median Interactions");
    // Left Spawn Town shows its own denominator and tracking start.
    expect(html).toContain("Left Spawn Town");
    expect(html).toContain("Joined since tracking began Oct 8, 2026");
    expect(html).toContain("75%");
    expect(html).toContain("of 4");
    // Data-backed steps whose denominator differs from the cohort say so.
    expect(html).toContain("Got diamonds");
    expect(html).toContain(
      "Resource milestones count the 4 players with resource stats.",
    );
    const journeyTable = html.slice(
      html.indexOf("New-player milestones reached"),
    );
    const journeyRows = journeyTable
      .slice(0, journeyTable.indexOf("</table>"))
      .match(/<th scope="row">/gu);
    expect(journeyRows?.length).toBe(NEW_PLAYER_JOURNEY_STEP_KEYS.length);
  });

  test("explains untracked Spawn Town departures and empty cohorts", () => {
    const untracked = renderToStaticMarkup(
      <NewPlayerJourneyPanel
        journey={{
          journeyTrackedSince: null,
          windows: [
            {
              ...journeyWindow("30d", 5),
              steps: [
                step("leftSpawn", { reached: 0, eligible: 0, percent: 0 }),
              ],
            },
          ],
        }}
      />,
    );
    expect(untracked).toContain("Not tracked yet");
    expect(untracked).toContain("—");

    const empty = renderToStaticMarkup(
      <NewPlayerJourneyPanel
        journey={{
          journeyTrackedSince: null,
          windows: [{ ...journeyWindow("30d", 0), steps: [] }],
        }}
      />,
    );
    expect(empty).toContain("No new players first joined since Oct 24.");
  });
});
