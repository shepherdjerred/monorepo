import { describe, expect, test } from "vitest";
import { PlayerIdSchema } from "@scout-for-lol/data";
import { generateLeaderboardEmbed } from "#src/discord/embeds/competition.ts";
import type { Standings } from "#src/league/competition/leaderboard-types.ts";
import { finalLeaderboardMessage } from "#src/league/tasks/competition/final-leaderboard-message.ts";
import { createTestCompetition } from "#src/testing/competitions/test-competition.ts";

const DAY = 24 * 60 * 60 * 1000;
const CLIMB = createTestCompetition({
  title: "New season climb",
  criteria: { type: "MOST_RANK_CLIMB", queues: ["solo"], aggregation: "MAX" },
  startDate: new Date(Date.now() - DAY),
  endDate: new Date(Date.now() + 30 * DAY),
});

function standings(
  placed: number,
  unranked: number,
  name = "Player",
): Standings {
  return {
    entries: Array.from({ length: placed }, (_, index) => ({
      playerId: PlayerIdSchema.parse(index + 1),
      playerName: `${name} ${(index + 1).toString()}`,
      score: 200 - index,
      rank: index + 1,
    })),
    unrecorded: Array.from({ length: unranked }, (_, index) => ({
      playerId: PlayerIdSchema.parse(1000 + index),
      playerName: `${name} W${(index + 1).toString()}`,
    })),
  };
}

function update(input: Standings) {
  const { fields = [] } = generateLeaderboardEmbed(CLIMB, input).toJSON();
  const value = (name: string) =>
    fields.find((field) => field.name.includes(name))?.value ?? "";
  return {
    participants: value("Participants"),
    standings: value("Standings").split("\n"),
    note: value("\u{200B}"),
  };
}

describe("a rank competition's update", () => {
  test("lists everyone before anyone is placed", () => {
    expect(update(standings(0, 3))).toEqual({
      participants: "3/50",
      standings: [
        "• Player W1 - No rank yet",
        "• Player W2 - No rank yet",
        "• Player W3 - No rank yet",
      ],
      note: "",
    });
  });

  test("lists players without a rank below the placed ones", () => {
    const { participants, standings: lines } = update(standings(2, 1));
    expect(participants).toBe("3/50");
    expect(lines).toEqual([
      expect.stringContaining("**1.** Player 1 - 200 LP gained"),
      expect.stringContaining("**2.** Player 2 - 199 LP gained"),
      "• Player W1 - No rank yet",
    ]);
  });

  test.each([
    [0, 17, 11, "7 more have no rank yet"],
    [8, 3, 11, "1 more has no rank yet"],
    [12, 4, 11, "4 more have no rank yet"],
  ])(
    "names ten of %i placed and %i without a rank, and counts the rest",
    (placed, unranked, count, last) => {
      const { standings: lines } = update(standings(placed, unranked));
      expect(lines).toHaveLength(count);
      expect(lines.at(-1)).toBe(last);
    },
  );

  test("says how many are in it when not every placed player is named", () => {
    expect(update(standings(12, 4)).note).toBe(
      "(Showing top 10 of 16 participants)",
    );
  });

  test("has no scores only when nobody is in it", () => {
    expect(update(standings(0, 0)).standings).toEqual([
      "No participants have scores yet.",
    ]);
  });
});

test("the final post says that no rank was recorded", () => {
  const post = finalLeaderboardMessage(CLIMB, standings(1, 2), undefined);
  expect(post).toContain("🥇 **Player 1** - 200\n• **Player W1** - No rank");
  expect(post).toContain("• **Player W2** - No rank recorded\n\nThank you");
});

test.each([
  [50, 0],
  [0, 50],
  [25, 25],
  [4, 46],
])(
  "%i placed and %i without a rank fit in a message with the longest names",
  (placed, unranked) => {
    const input = standings(placed, unranked, "W".repeat(200));
    const { standings: lines } = update(input);
    expect(lines.join("\n").length).toBeLessThanOrEqual(1024);
    expect(lines.length).toBeGreaterThan(8);
    const longest = { ...CLIMB, title: "T".repeat(100) };
    const post = finalLeaderboardMessage(longest, input, "January 7");
    expect(post.length).toBeLessThanOrEqual(2000);
    expect(post).toContain(unranked > 0 ? "have no rank recorded" : "...and");
  },
);
