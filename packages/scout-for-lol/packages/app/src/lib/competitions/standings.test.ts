import { PlayerIdSchema, type CompetitionCriteria } from "@scout-for-lol/data";
import { describe, expect, it } from "vitest";
import {
  resultSentence,
  scoreLabel,
  winners,
  type Standing,
} from "#src/lib/competitions/standings.ts";

const CRITERIA: CompetitionCriteria = {
  type: "HIGHEST_RANK",
  queues: ["solo"],
  aggregation: "MAX",
};

function entry(playerName: string, rank: number, lp: number): Standing {
  return {
    playerId: PlayerIdSchema.parse(lp),
    playerName,
    rank,
    score: { tier: "emerald", division: 1, lp, wins: 10, losses: 5 },
  };
}

describe("scoreLabel", () => {
  it("keeps the LP that orders players within a division", () => {
    expect(scoreLabel(entry("RiverQuartz", 1, 90), CRITERIA)).toBe(
      "Emerald I, 90 LP",
    );
  });
});

describe("first place", () => {
  const river = entry("RiverQuartz", 1, 90);

  it("names one winner", () => {
    expect(resultSentence([river, entry("TidalWren", 2, 10)], CRITERIA)).toBe(
      "RiverQuartz won with Emerald I, 90 LP.",
    );
  });

  it("names both of two tied players", () => {
    expect(resultSentence([river, entry("TidalWren", 1, 90)], CRITERIA)).toBe(
      "RiverQuartz and TidalWren tied for first with Emerald I, 90 LP.",
    );
  });

  it("counts a bigger tie", () => {
    const tied = [river, entry("TidalWren", 1, 90), entry("Marrow", 1, 90)];
    expect(winners(tied)).toMatchObject({ who: "3 players", tied: true });
  });

  it("says nothing without standings", () => {
    expect(winners([])).toBeUndefined();
  });
});
