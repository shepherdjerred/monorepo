import { describe, expect, test } from "vitest";
import { DiscordChannelIdSchema } from "@scout-for-lol/data";
import {
  factsNeedSummary,
  intentFactRows,
  intentTitle,
  scheduleText,
  type IntentFacts,
  type IntentNames,
} from "#src/lib/explore/explore-intent-facts.ts";

const CHANNEL = DiscordChannelIdSchema.parse("200000000000000001");
const NAMES: IntentNames = {
  server: "Rift Study Group",
  channel: (id) => (id === CHANNEL ? "general" : undefined),
};

const COMPETITION = {
  kind: "competition",
  description: "Ranked only",
  criteria: { type: "HIGHEST_WIN_RATE", minGames: 10, queues: ["solo"] },
  gameVariant: "MODERN",
  dates: {
    type: "FIXED_DATES",
    startDate: "2027-01-01T08:00:00.000Z",
    endDate: "2027-02-01T07:59:00.000Z",
  },
  timezone: "America/Los_Angeles",
  visibility: "INVITE_ONLY",
  players: { names: ["RiverQuartz"], missing: 0 },
  maxParticipants: 50,
  standings: { cronExpression: "0 9 * * 0", timezone: "America/Los_Angeles" },
} satisfies IntentFacts;

function values(rows: ReturnType<typeof intentFactRows>) {
  return Object.fromEntries(rows.map((row) => [row.label, row.value]));
}

function who(names: string[], missing: number) {
  const facts = { ...COMPETITION, players: { names, missing } };
  return values(intentFactRows(facts, {}, NAMES))["Who"];
}

describe("intentFactRows", () => {
  test("describes a competition, with its days in its own timezone", () => {
    expect(
      values(intentFactRows(COMPETITION, { channelId: CHANNEL }, NAMES)),
    ).toEqual({
      "Win by": "Highest win rate",
      Games: "Ranked Solo/Duo, at least 10",
      When: "Jan 1 to Jan 31, 2027",
      Who: "RiverQuartz",
      Joining: "Invite only",
      Standings: "Weekly · Sundays at 9:00 AM, America/Los Angeles",
      About: "Ranked only",
      Channel: "#general",
      Server: "Rift Study Group",
    });
  });

  test("names five, counts the rest, and says who is gone", () => {
    expect(who(["A", "B", "C", "D", "E"], 0)).toBe("A, B, C, D, E");
    expect(who(["A", "B", "C", "D", "E", "F", "G", "H"], 1)).toBe(
      "A, B, C, D, E and 3 more · 1 no longer tracked",
    );
    expect(who([], 2)).toBe("2 no longer tracked");
    expect(who([], 0)).toBe("Nobody yet");
  });

  test("shortens both ranked queues, keeps both years, and ends with About", () => {
    const facts: IntentFacts = {
      ...COMPETITION,
      kind: "competition",
      criteria: { type: "MOST_GAMES_PLAYED", queues: ["flex", "solo"] },
      dates: {
        type: "FIXED_DATES",
        startDate: "2026-12-20T08:00:00.000Z",
        endDate: "2027-01-11T07:59:00.000Z",
      },
    };
    const rows = intentFactRows(facts, {}, NAMES);
    expect(values(rows)).toMatchObject({
      Games: "Ranked",
      When: "Dec 20, 2026 to Jan 10, 2027",
    });
    expect(rows.at(-1)).toEqual({ label: "About", value: "Ranked only" });
  });

  test("follows the reader's own change to who is in it", () => {
    const rows = intentFactRows(
      COMPETITION,
      { includeAllTrackedPlayers: true },
      NAMES,
    );
    expect(values(rows)["Who"]).toBe("All tracked players, up to 50");
  });

  test("lists only what a report update changes", () => {
    const facts = {
      kind: "report_update",
      description: null,
      isEnabled: false,
      changesQuery: true,
    } satisfies IntentFacts;
    expect(
      values(intentFactRows(facts, { cronExpression: "0 9 * * 1" }, NAMES)),
    ).toEqual({
      Posts: "Weekly · Mondays at 9:00 AM",
      Status: "Off",
      Query: "Changed",
      Server: "Rift Study Group",
    });
    // Its rows cannot say which report, so the summary has to stay.
    expect(factsNeedSummary(facts, {}, NAMES)).toBe(true);
    expect(intentTitle(facts, {})).toBe("Report changes");
  });

  test("names both ends of a feed move, or asks for the summary", () => {
    const facts = {
      kind: "subscription_update",
      aliases: "all",
      fromChannelId: DiscordChannelIdSchema.parse("200000000000000009"),
      queues: [],
    } satisfies IntentFacts;
    expect(values(intentFactRows(facts, {}, NAMES))).toEqual({
      Who: "All tracked players",
      Games: "All queues",
      Server: "Rift Study Group",
    });
    expect(factsNeedSummary(facts, {}, NAMES)).toBe(true);
  });
});

test("an unusual schedule shows as it is stored", () => {
  expect(scheduleText("15 7 * * 3", "UTC")).toBe("15 7 * * 3, UTC");
});
