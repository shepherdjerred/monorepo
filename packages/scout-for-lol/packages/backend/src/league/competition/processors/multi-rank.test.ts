import { describe, expect, test } from "vitest";
import {
  AccountIdSchema,
  PlayerIdSchema,
  rankToLeaguePoints,
  type MostRankClimbCriteria,
  type Rank,
  type Ranks,
} from "@scout-for-lol/data";
import { processHighestRank } from "#src/league/competition/processors/highest-rank.ts";
import { processMostRankClimb } from "#src/league/competition/processors/most-rank-climb.ts";
import type { PlayerWithAccounts } from "#src/league/competition/processors/types.ts";
import { testAccountId, testPuuid } from "#src/testing/test-ids.ts";

const player: PlayerWithAccounts = {
  id: PlayerIdSchema.parse(1),
  alias: "Multi-ladder player",
  discordId: testAccountId("90000001"),
  accounts: [
    {
      id: AccountIdSchema.parse(1),
      alias: "Multi-ladder player",
      puuid: testPuuid("multi-rank"),
      region: "AMERICA_NORTH",
    },
  ],
};

function rank(
  tier: Rank["tier"],
  division: Rank["division"],
  lp: number,
): Rank {
  return { tier, division, lp, wins: 20, losses: 18 };
}

const goldIV = rank("gold", 4, 10);
const platinumII = rank("platinum", 2, 10);
const platinumI = rank("platinum", 1, 75);
const diamondIV = rank("diamond", 4, 10);
const diamondIII = rank("diamond", 3, 40);
const diamondII = rank("diamond", 2, 80);

describe("multi-ladder highest rank", () => {
  test("uses the best selected ladder for MAX, including Ranked 5s", () => {
    const result = processHighestRank(
      [player],
      {
        type: "HIGHEST_RANK",
        aggregation: "MAX",
        queues: ["solo", "flex", "ranked 5s"],
      },
      {
        [player.id]: {
          solo: platinumI,
          flex: diamondIII,
          ranked5s: diamondII,
        },
      },
    );

    expect(result[0]?.score).toEqual(diamondII);
    expect(result[0]?.metadata?.["winningQueue"]).toBe("ranked 5s");
  });

  test("sums available ladders and ignores missing ladders", () => {
    const result = processHighestRank(
      [player],
      {
        type: "HIGHEST_RANK",
        aggregation: "SUM",
        queues: ["solo", "flex", "ranked 5s"],
      },
      { [player.id]: { solo: platinumI, ranked5s: diamondII } },
    );

    expect(result[0]?.score).toBe(
      rankToLeaguePoints(platinumI) + rankToLeaguePoints(diamondII),
    );
  });
});

/** One player's climb between two readings, a month apart unless told. */
function climbOver(
  criteria: MostRankClimbCriteria,
  start: Ranks,
  end: Ranks,
  [startAt, endAt] = ["2026-05-01T00:00:00Z", "2026-05-31T00:00:00Z"],
) {
  return processMostRankClimb(
    [player],
    criteria,
    { [player.id]: { ranks: start, at: new Date(startAt) } },
    { [player.id]: { ranks: end, at: new Date(endAt) } },
  );
}

describe("multi-ladder rank climb", () => {
  test("uses the largest complete climb for MAX when every climb is negative", () => {
    const result = climbOver(
      {
        type: "MOST_RANK_CLIMB",
        aggregation: "MAX",
        queues: ["solo", "flex", "ranked 5s"],
      },
      { solo: diamondII, ranked5s: platinumI },
      { solo: diamondIII, ranked5s: platinumII },
    );
    const soloChange =
      rankToLeaguePoints(diamondIII) - rankToLeaguePoints(diamondII);
    const ranked5sChange =
      rankToLeaguePoints(platinumII) - rankToLeaguePoints(platinumI);

    expect(result[0]?.score).toBe(Math.max(soloChange, ranked5sChange));
    expect(result[0]?.metadata?.["winningQueue"]).toBe(
      soloChange > ranked5sChange ? "solo" : "ranked 5s",
    );
  });

  test("sums complete selected-ladder changes and ignores incomplete ladders", () => {
    const result = climbOver(
      {
        type: "MOST_RANK_CLIMB",
        aggregation: "SUM",
        queues: ["solo", "flex", "ranked 5s"],
      },
      {
        solo: goldIV,
        flex: platinumII,
        ranked5s: platinumII,
      },
      { solo: diamondIV, ranked5s: platinumI },
    );

    expect(result[0]?.score).toBe(
      rankToLeaguePoints(diamondIV) -
        rankToLeaguePoints(goldIV) +
        rankToLeaguePoints(platinumI) -
        rankToLeaguePoints(platinumII),
    );
  });

  const solo: MostRankClimbCriteria = {
    type: "MOST_RANK_CLIMB",
    aggregation: "MAX",
    queues: ["solo"],
  };

  const climb = (from: Rank, to: Rank) =>
    climbOver(solo, { solo: from }, { solo: to })[0];

  test("counts a climb across Master, Grandmaster and Challenger as its LP", () => {
    const promoted = climb(rank("diamond", 1, 99), rank("master", 1, 20));
    expect(promoted?.score).toBe(21);
    expect(promoted?.metadata).toMatchObject({ startLP: 2799, endLP: 2820 });
    expect(
      climb(rank("master", 1, 400), rank("grandmaster", 1, 420))?.score,
    ).toBe(20);
    expect(
      climb(rank("challenger", 1, 900), rank("grandmaster", 1, 880))?.score,
    ).toBe(-20);
  });

  test("leaves out a climb over the yearly reset, even with as many games", () => {
    const reset = ["2026-12-20T00:00:00Z", "2027-01-20T00:00:00Z"] as const;
    expect(
      climbOver(solo, { solo: diamondII }, { solo: goldIV }, [...reset]),
    ).toEqual([]);
    expect(
      climbOver(solo, { solo: goldIV }, { solo: rank("gold", 4, 31) })[0]
        ?.score,
    ).toBe(21);
  });

  test("leaves out a ladder whose season began again since the start", () => {
    const newSeason = { ...rank("gold", 1, 50), wins: 3, losses: 2 };
    expect(climbOver(solo, { solo: goldIV }, { solo: newSeason })).toEqual([]);

    const [entry] = climbOver(
      { ...solo, aggregation: "SUM", queues: ["solo", "flex"] },
      { solo: diamondII, flex: platinumII },
      { solo: newSeason, flex: platinumI },
    );
    expect(entry?.score).toBe(165);
    expect(entry?.metadata?.["winningQueue"]).toBe("flex");
  });
});
