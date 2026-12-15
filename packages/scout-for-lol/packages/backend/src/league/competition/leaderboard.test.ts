import { describe, expect, test } from "vitest";
import { PlayerIdSchema, type PlayerId, type Rank } from "@scout-for-lol/data";
import type { LeaderboardEntry } from "#src/league/competition/processors/types.ts";
import {
  assignRanks,
  scoresAreEqual,
} from "#src/league/competition/leaderboard-ranking.ts";

// ============================================================================
// Test Helpers
// ============================================================================

/**
 * Create a mock leaderboard entry with numeric score
 */
function createEntry(playerId: PlayerId, score: number): LeaderboardEntry {
  return {
    playerId,
    playerName: `Player${playerId.toString()}`,
    score,
  };
}

/**
 * Create a mock leaderboard entry with Rank score
 */
function createRankEntry(playerId: PlayerId, rank: Rank): LeaderboardEntry {
  return {
    playerId,
    playerName: `Player${playerId.toString()}`,
    score: rank,
  };
}

// ============================================================================
// Unit Tests
// ============================================================================

describe("Leaderboard Ranking Logic", () => {
  describe("assignRanks - numeric scores", () => {
    test("should assign ranks correctly with no ties", () => {
      const entries = [
        createEntry(PlayerIdSchema.parse(1), 100),
        createEntry(PlayerIdSchema.parse(2), 80),
        createEntry(PlayerIdSchema.parse(3), 60),
      ];

      const ranked = assignRanks(entries);

      expect(ranked).toHaveLength(3);
      expect(ranked[0]).toMatchObject({ playerId: 1, score: 100, rank: 1 });
      expect(ranked[1]).toMatchObject({ playerId: 2, score: 80, rank: 2 });
      expect(ranked[2]).toMatchObject({ playerId: 3, score: 60, rank: 3 });
    });

    test("should handle ties correctly (same rank, skip next)", () => {
      const entries = [
        createEntry(PlayerIdSchema.parse(1), 100),
        createEntry(PlayerIdSchema.parse(2), 80),
        createEntry(PlayerIdSchema.parse(3), 80),
        createEntry(PlayerIdSchema.parse(4), 60),
      ];

      const ranked = assignRanks(entries);

      expect(ranked).toHaveLength(4);
      expect(ranked[0]).toMatchObject({ playerId: 1, score: 100, rank: 1 });
      expect(ranked[1]).toMatchObject({ playerId: 2, score: 80, rank: 2 });
      expect(ranked[2]).toMatchObject({ playerId: 3, score: 80, rank: 2 }); // Same rank
      expect(ranked[3]).toMatchObject({ playerId: 4, score: 60, rank: 4 }); // Skip rank 3
    });

    test("should handle three-way ties", () => {
      const entries = [
        createEntry(PlayerIdSchema.parse(1), 100),
        createEntry(PlayerIdSchema.parse(2), 50),
        createEntry(PlayerIdSchema.parse(3), 50),
        createEntry(PlayerIdSchema.parse(4), 50),
        createEntry(PlayerIdSchema.parse(5), 20),
      ];

      const ranked = assignRanks(entries);

      expect(ranked).toHaveLength(5);
      expect(ranked[0]).toMatchObject({ rank: 1 });
      expect(ranked[1]).toMatchObject({ rank: 2 });
      expect(ranked[2]).toMatchObject({ rank: 2 });
      expect(ranked[3]).toMatchObject({ rank: 2 });
      expect(ranked[4]).toMatchObject({ rank: 5 }); // Skip ranks 3 and 4
    });

    test("should handle all entries having same score", () => {
      const entries = [
        createEntry(PlayerIdSchema.parse(1), 100),
        createEntry(PlayerIdSchema.parse(2), 100),
        createEntry(PlayerIdSchema.parse(3), 100),
      ];

      const ranked = assignRanks(entries);

      expect(ranked).toHaveLength(3);
      expect(ranked[0]).toMatchObject({ rank: 1 });
      expect(ranked[1]).toMatchObject({ rank: 1 });
      expect(ranked[2]).toMatchObject({ rank: 1 });
    });

    test("should handle empty array", () => {
      const entries: LeaderboardEntry[] = [];

      const ranked = assignRanks(entries);

      expect(ranked).toHaveLength(0);
    });

    test("should handle single entry", () => {
      const entries = [createEntry(PlayerIdSchema.parse(1), 100)];

      const ranked = assignRanks(entries);

      expect(ranked).toHaveLength(1);
      expect(ranked[0]).toMatchObject({ playerId: 1, score: 100, rank: 1 });
    });
  });
});

describe("Leaderboard Ranking Logic - Rank Scores", () => {
  describe("assignRanks - Rank scores", () => {
    test("should assign ranks correctly with no ties (different tiers)", () => {
      const entries = [
        createRankEntry(PlayerIdSchema.parse(1), {
          tier: "diamond",
          division: 2,
          lp: 50,
          wins: 100,
          losses: 50,
        }),
        createRankEntry(PlayerIdSchema.parse(2), {
          tier: "platinum",
          division: 1,
          lp: 75,
          wins: 80,
          losses: 60,
        }),
        createRankEntry(PlayerIdSchema.parse(3), {
          tier: "gold",
          division: 3,
          lp: 20,
          wins: 50,
          losses: 50,
        }),
      ];

      const ranked = assignRanks(entries);

      expect(ranked).toHaveLength(3);
      expect(ranked[0]).toMatchObject({ playerId: 1, rank: 1 });
      expect(ranked[1]).toMatchObject({ playerId: 2, rank: 2 });
      expect(ranked[2]).toMatchObject({ playerId: 3, rank: 3 });
    });

    test("should handle ties with same rank (same tier, division, and LP)", () => {
      const sameRank: Rank = {
        tier: "gold",
        division: 2,
        lp: 50,
        wins: 50,
        losses: 50,
      };

      const entries = [
        createRankEntry(PlayerIdSchema.parse(1), {
          tier: "diamond",
          division: 4,
          lp: 0,
          wins: 100,
          losses: 50,
        }),
        createRankEntry(PlayerIdSchema.parse(2), sameRank),
        createRankEntry(PlayerIdSchema.parse(3), sameRank),
        createRankEntry(PlayerIdSchema.parse(4), {
          tier: "silver",
          division: 1,
          lp: 90,
          wins: 30,
          losses: 30,
        }),
      ];

      const ranked = assignRanks(entries);

      expect(ranked).toHaveLength(4);
      expect(ranked[0]).toMatchObject({ rank: 1 });
      expect(ranked[1]).toMatchObject({ rank: 2 });
      expect(ranked[2]).toMatchObject({ rank: 2 }); // Same rank
      expect(ranked[3]).toMatchObject({ rank: 4 }); // Skip rank 3
    });

    test.each([
      {
        name: "should differentiate between same tier but different divisions",
        ranks: [
          { division: 1 as const, lp: 0 },
          { division: 2 as const, lp: 0 },
          { division: 3 as const, lp: 0 },
        ],
      },
      {
        name: "should differentiate between same tier/division but different LP",
        ranks: [
          { division: 2 as const, lp: 90 },
          { division: 2 as const, lp: 50 },
          { division: 2 as const, lp: 10 },
        ],
      },
    ])("$name", ({ ranks }) => {
      const entries = ranks.map(({ division, lp }, idx) =>
        createRankEntry(PlayerIdSchema.parse(idx + 1), {
          tier: "gold",
          division,
          lp,
          wins: 50,
          losses: 50,
        }),
      );

      const ranked = assignRanks(entries);

      expect(ranked).toHaveLength(3);
      expect(ranked.map((entry) => entry.rank)).toEqual([1, 2, 3]);
    });
  });
});

describe("Leaderboard Ranking Logic - Score Equality", () => {
  describe("scoresAreEqual", () => {
    test("should return true for equal numeric scores", () => {
      expect(scoresAreEqual(100, 100)).toBe(true);
    });

    test("should return false for different numeric scores", () => {
      expect(scoresAreEqual(100, 90)).toBe(false);
    });

    test("should return true for equal Rank scores", () => {
      const rank1: Rank = {
        tier: "gold",
        division: 2,
        lp: 50,
        wins: 50,
        losses: 50,
      };
      const rank2: Rank = {
        tier: "gold",
        division: 2,
        lp: 50,
        wins: 60,
        losses: 40,
      }; // Different W/L doesn't matter

      expect(scoresAreEqual(rank1, rank2)).toBe(true);
    });

    test("should return false for different Rank scores (different tiers)", () => {
      const rank1: Rank = {
        tier: "gold",
        division: 2,
        lp: 50,
        wins: 50,
        losses: 50,
      };
      const rank2: Rank = {
        tier: "silver",
        division: 2,
        lp: 50,
        wins: 50,
        losses: 50,
      };

      expect(scoresAreEqual(rank1, rank2)).toBe(false);
    });

    test("should return false for different Rank scores (different divisions)", () => {
      const rank1: Rank = {
        tier: "gold",
        division: 1,
        lp: 50,
        wins: 50,
        losses: 50,
      };
      const rank2: Rank = {
        tier: "gold",
        division: 2,
        lp: 50,
        wins: 50,
        losses: 50,
      };

      expect(scoresAreEqual(rank1, rank2)).toBe(false);
    });

    test("should return false for different Rank scores (different LP)", () => {
      const rank1: Rank = {
        tier: "gold",
        division: 2,
        lp: 50,
        wins: 50,
        losses: 50,
      };
      const rank2: Rank = {
        tier: "gold",
        division: 2,
        lp: 60,
        wins: 50,
        losses: 50,
      };

      expect(scoresAreEqual(rank1, rank2)).toBe(false);
    });

    test("should return false for mixed types (number vs Rank)", () => {
      const rank: Rank = {
        tier: "gold",
        division: 2,
        lp: 50,
        wins: 50,
        losses: 50,
      };

      expect(scoresAreEqual(100, rank)).toBe(false);
      expect(scoresAreEqual(rank, 100)).toBe(false);
    });
  });
});
