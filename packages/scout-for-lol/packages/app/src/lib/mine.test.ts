import { PlayerIdSchema } from "@scout-for-lol/data";
import { describe, expect, test } from "vitest";
import { leaderLine, scoreLabel } from "#src/lib/competitions/mine.ts";
import { scheduleLabel } from "#src/lib/reports/mine.ts";

const climb = {
  type: "MOST_RANK_CLIMB" as const,
  queues: ["solo" as const],
  aggregation: "MAX" as const,
};

function standing(
  playerId: number,
  playerName: string,
  score: number,
  rank: number,
) {
  return {
    playerId: PlayerIdSchema.parse(playerId),
    playerName,
    score,
    rank,
  };
}

describe("competition standings words", () => {
  test("names the leader and the margin, or the tie", () => {
    const entries = [
      standing(1, "RiverQuartz", 104, 1),
      standing(2, "Northstar", 63, 2),
    ];
    expect(leaderLine(entries, climb, 2)).toBe("RiverQuartz leads by 41 LP.");
    expect(leaderLine(entries, climb, 1)).toBe("You lead by 41 LP.");
    expect(
      leaderLine(
        [standing(1, "A", 5, 1), standing(2, "B", 5, 1)],
        climb,
        undefined,
      ),
    ).toBe("A and B are level.");
    expect(leaderLine([], climb, undefined)).toBeUndefined();
  });

  test("reads a win rate as a percentage and signs a climb", () => {
    expect(scoreLabel(104, climb)).toBe("+104 LP");
    expect(
      scoreLabel(0.625, {
        type: "HIGHEST_WIN_RATE",
        queues: ["solo"],
        minGames: 10,
      }),
    ).toBe("62.5% win rate");
  });
});

describe("report schedule words", () => {
  test("shortens common schedules and leaves others as written", () => {
    expect(scheduleLabel("0 0 * * 1")).toBe("Mondays");
    expect(scheduleLabel("0 9 * * *")).toBe("Daily");
    expect(scheduleLabel("0 0 1 * *")).toBe("Monthly");
    expect(scheduleLabel("*/5 * * * *")).toBe("*/5 * * * *");
  });
});
