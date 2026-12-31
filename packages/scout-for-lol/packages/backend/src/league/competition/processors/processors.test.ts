import { describe, expect, it } from "vitest";
import {
  type Rank,
  type Ranks,
  AccountIdSchema,
  PlayerIdSchema,
  rankToLeaguePoints,
} from "@scout-for-lol/data";
import {
  processRankCriteria,
  type RankCompetitionCriteria,
} from "#src/league/competition/processors/index.ts";
import type { PlayerWithAccounts } from "#src/league/competition/processors/types.ts";

import { testAccountId, testPuuid } from "#src/testing/test-ids.ts";

// ============================================================================
// Test Fixtures
// ============================================================================

function createPlayer(
  id: number,
  alias: string,
  puuidSuffix: string,
): PlayerWithAccounts {
  return {
    id: PlayerIdSchema.parse(id),
    alias,
    discordId: testAccountId(String(id)),
    accounts: [
      {
        id: AccountIdSchema.parse(id),
        alias,
        puuid: testPuuid(puuidSuffix),
        region: "AMERICA_NORTH",
      },
    ],
  };
}

const playerA = createPlayer(1, "PlayerA", "a");
const playerB = createPlayer(2, "PlayerB", "b");
const playerC = createPlayer(3, "PlayerC", "c");
const allParticipants = [playerA, playerB, playerC];

const highestSoloRankCriteria: RankCompetitionCriteria = {
  type: "HIGHEST_RANK",
  aggregation: "MAX",
  queues: ["solo"],
};
const soloRankClimbCriteria: RankCompetitionCriteria = {
  type: "MOST_RANK_CLIMB",
  aggregation: "MAX",
  queues: ["solo"],
};

// ============================================================================
// Test Fixtures - Ranks
// ============================================================================

const diamondII: Rank = {
  tier: "diamond",
  division: 2,
  lp: 50,
  wins: 100,
  losses: 80,
};

const diamondIII: Rank = {
  tier: "diamond",
  division: 3,
  lp: 75,
  wins: 90,
  losses: 85,
};

const platinumI: Rank = {
  tier: "platinum",
  division: 1,
  lp: 80,
  wins: 80,
  losses: 70,
};

const goldIV: Rank = {
  tier: "gold",
  division: 4,
  lp: 20,
  wins: 50,
  losses: 50,
};

const diamondIV: Rank = {
  tier: "diamond",
  division: 4,
  lp: 30,
  wins: 120,
  losses: 100,
};

const platinumII: Rank = {
  tier: "platinum",
  division: 2,
  lp: 60,
  wins: 75,
  losses: 70,
};

const silverIV: Rank = {
  tier: "silver",
  division: 4,
  lp: 10,
  wins: 30,
  losses: 28,
};

const goldI: Rank = {
  tier: "gold",
  division: 1,
  lp: 75,
  wins: 60,
  losses: 55,
};

const platinumIV: Rank = {
  tier: "platinum",
  division: 4,
  lp: 15,
  wins: 75,
  losses: 65,
};

type RankScenario = {
  criteria: RankCompetitionCriteria;
  participants: PlayerWithAccounts[];
  currentRanks?: Record<number, Ranks>;
  startSnapshots?: Record<number, Ranks>;
  endSnapshots?: Record<number, Ranks>;
};

function takenAt(snapshots: Record<number, Ranks>, at: string) {
  return Object.fromEntries(
    Object.entries(snapshots).map(([id, ranks]) => [
      id,
      { ranks, at: new Date(at) },
    ]),
  );
}

function processRankScenario({
  criteria,
  participants,
  currentRanks = {},
  startSnapshots = {},
  endSnapshots = {},
}: RankScenario) {
  return processRankCriteria(criteria, participants, {
    currentRanks,
    startSnapshots: takenAt(startSnapshots, "2026-05-01T00:00:00.000Z"),
    endSnapshots: takenAt(endSnapshots, "2026-05-31T00:00:00.000Z"),
  });
}

// ============================================================================
// Tests: Highest Rank
// ============================================================================

describe("processHighestRank", () => {
  it("should rank players by current rank (Diamond II > Diamond III > Platinum I)", () => {
    const currentRanks: Record<number, Ranks> = {
      [playerA.id]: { solo: diamondII },
      [playerB.id]: { solo: platinumI },
      [playerC.id]: { solo: diamondIII },
    };

    const result = processRankScenario({
      criteria: highestSoloRankCriteria,
      participants: allParticipants,
      currentRanks,
    });

    expect(result.length).toBe(3);

    const playerAEntry = result.find((e) => e.playerId === playerA.id);
    const playerBEntry = result.find((e) => e.playerId === playerB.id);
    const playerCEntry = result.find((e) => e.playerId === playerC.id);

    expect(playerAEntry?.score).toEqual(diamondII);
    expect(playerBEntry?.score).toEqual(platinumI);
    expect(playerCEntry?.score).toEqual(diamondIII);

    expect(playerAEntry?.metadata?.["leaguePoints"]).toBe(
      rankToLeaguePoints(diamondII),
    );
    expect(playerCEntry?.metadata?.["leaguePoints"]).toBe(
      rankToLeaguePoints(diamondIII),
    );
    expect(playerBEntry?.metadata?.["leaguePoints"]).toBe(
      rankToLeaguePoints(platinumI),
    );
  });

  const missingRankScenarios: {
    name: string;
    currentRanks: Record<number, Ranks>;
  }[] = [
    {
      name: "players absent from the ranks map",
      currentRanks: { [playerA.id]: { solo: diamondII } },
    },
    {
      name: "players whose ranks entry is missing the requested queue",
      currentRanks: {
        [playerA.id]: { solo: diamondII },
        [playerB.id]: { flex: platinumI },
      },
    },
  ];

  it.each(missingRankScenarios)("should skip $name", ({ currentRanks }) => {
    const result = processRankScenario({
      criteria: highestSoloRankCriteria,
      participants: [playerA, playerB],
      currentRanks,
    });

    expect(result.length).toBe(1);
    expect(result[0]?.playerId).toBe(playerA.id);
    expect(
      result.find((entry) => entry.playerId === playerB.id),
    ).toBeUndefined();
  });

  it("should not fabricate Iron IV 0 LP entries for any participant", () => {
    const currentRanks: Record<number, Ranks> = {
      [playerA.id]: { solo: diamondII },
    };

    const result = processRankScenario({
      criteria: highestSoloRankCriteria,
      participants: allParticipants,
      currentRanks,
    });

    const ironIvShape = {
      tier: "iron",
      division: 4,
      lp: 0,
      wins: 0,
      losses: 0,
    };
    for (const entry of result) {
      expect(entry.score).not.toEqual(ironIvShape);
    }
  });
});

// ============================================================================
// Tests: Most Rank Climb
// ============================================================================

describe("processMostRankClimb", () => {
  it("should calculate LP gained from start to end", () => {
    const startSnapshots: Record<number, Ranks> = {
      [playerA.id]: { solo: goldIV },
      [playerB.id]: { solo: platinumII },
    };

    const endSnapshots: Record<number, Ranks> = {
      [playerA.id]: { solo: diamondIV },
      [playerB.id]: { solo: platinumI },
    };

    const result = processRankScenario({
      criteria: soloRankClimbCriteria,
      participants: [playerA, playerB],
      startSnapshots,
      endSnapshots,
    });

    const playerAEntry = result.find((e) => e.playerId === playerA.id);
    const playerBEntry = result.find((e) => e.playerId === playerB.id);

    const playerALPGain =
      rankToLeaguePoints(diamondIV) - rankToLeaguePoints(goldIV);
    const playerBLPGain =
      rankToLeaguePoints(platinumI) - rankToLeaguePoints(platinumII);

    expect(playerAEntry?.score).toBe(playerALPGain);
    expect(playerBEntry?.score).toBe(playerBLPGain);
    expect(playerALPGain).toBeGreaterThan(playerBLPGain);
  });

  it("should skip participants without START snapshot (unranked at competition start)", () => {
    const startSnapshots: Record<number, Ranks> = {
      [playerA.id]: { solo: goldIV },
    };

    const endSnapshots: Record<number, Ranks> = {
      [playerA.id]: { solo: diamondIV },
      [playerB.id]: { solo: goldI },
    };

    const result = processRankScenario({
      criteria: soloRankClimbCriteria,
      participants: [playerA, playerB],
      startSnapshots,
      endSnapshots,
    });

    expect(result.length).toBe(1);
    expect(result[0]?.playerId).toBe(playerA.id);
  });

  it("should skip participants without END snapshot", () => {
    const startSnapshots: Record<number, Ranks> = {
      [playerA.id]: { solo: goldIV },
      [playerB.id]: { solo: silverIV },
    };

    const endSnapshots: Record<number, Ranks> = {
      [playerA.id]: { solo: diamondIV },
    };

    const result = processRankScenario({
      criteria: soloRankClimbCriteria,
      participants: [playerA, playerB],
      startSnapshots,
      endSnapshots,
    });

    expect(result.length).toBe(1);
    expect(result[0]?.playerId).toBe(playerA.id);
  });

  it("should skip participants without rank data for the specific queue", () => {
    const startSnapshots: Record<number, Ranks> = {
      [playerA.id]: { solo: goldIV },
      [playerB.id]: { flex: silverIV },
    };

    const endSnapshots: Record<number, Ranks> = {
      [playerA.id]: { solo: diamondIV },
      [playerB.id]: { flex: goldI },
    };

    const result = processRankScenario({
      criteria: soloRankClimbCriteria,
      participants: [playerA, playerB],
      startSnapshots,
      endSnapshots,
    });

    expect(result.length).toBe(1);
    expect(result[0]?.playerId).toBe(playerA.id);
  });

  it("should include participant who gets ranked mid-competition (has both snapshots)", () => {
    const startSnapshots: Record<number, Ranks> = {
      [playerA.id]: { solo: goldIV },
      [playerB.id]: { solo: silverIV },
    };

    const endSnapshots: Record<number, Ranks> = {
      [playerA.id]: { solo: diamondIV },
      [playerB.id]: { solo: platinumIV },
    };

    const result = processRankScenario({
      criteria: soloRankClimbCriteria,
      participants: [playerA, playerB],
      startSnapshots,
      endSnapshots,
    });

    expect(result.length).toBe(2);

    const playerAEntry = result.find((e) => e.playerId === playerA.id);
    const playerBEntry = result.find((e) => e.playerId === playerB.id);

    expect(playerAEntry).toBeDefined();
    expect(playerBEntry).toBeDefined();

    const playerALPGain =
      rankToLeaguePoints(diamondIV) - rankToLeaguePoints(goldIV);
    const playerBLPGain =
      rankToLeaguePoints(platinumIV) - rankToLeaguePoints(silverIV);

    expect(playerAEntry?.score).toBe(playerALPGain);
    expect(playerBEntry?.score).toBe(playerBLPGain);
  });
});

// ============================================================================
// Tests: Dispatcher Exhaustiveness
// ============================================================================

describe("processRankCriteria dispatcher", () => {
  it("should handle both rank criteria types without errors", () => {
    const emptyParticipants: PlayerWithAccounts[] = [];
    const emptySnapshots = {
      currentRanks: {},
      startSnapshots: {},
      endSnapshots: {},
    };

    expect(() =>
      processRankCriteria(
        highestSoloRankCriteria,
        emptyParticipants,
        emptySnapshots,
      ),
    ).not.toThrow();

    expect(() =>
      processRankCriteria(
        soloRankClimbCriteria,
        emptyParticipants,
        emptySnapshots,
      ),
    ).not.toThrow();
  });
});
