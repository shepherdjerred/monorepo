import {
  DareContractSchema,
  DareSqlEvidenceSchema,
  LeaguePuuidSchema,
  RiotMatchIdSchema,
  type DareActivation,
  type Rank,
} from "@scout-for-lol/data";
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { dareSqlContractCore } from "#src/dares/dare-test-fixtures.ts";
import { evaluateRankEvidence } from "#src/dares/lifecycle/dare-activation-evaluation.ts";
import { currentDareRanks } from "#src/dares/settlement/dare-current-ranks.ts";
import { saveMatchRankHistory } from "#src/league/model/rank-history.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import { testPuuid } from "#src/testing/test-ids.ts";

const { prisma } = createTestDatabase("dare-current-ranks");
const PUUID = LeaguePuuidSchema.parse(testPuuid("dare-current-ranks"));
const HASH = "a".repeat(64);

function rank(
  tier: Rank["tier"],
  division: Rank["division"],
  lp: number,
  wins = 60,
): Rank {
  return { tier, division, lp, wins, losses: 40 };
}

let nextMatch = 9_300_000_000;

async function played(platform: string, at: string, after: Rank) {
  nextMatch += 1;
  const capturedAt = new Date(at);
  await saveMatchRankHistory({
    matchId: RiotMatchIdSchema.parse(`${platform}_${nextMatch.toString()}`),
    puuid: PUUID,
    queueType: "solo",
    rankBefore: undefined,
    rankAfter: after,
    matchGameCreationTimestamp: capturedAt.getTime() - 1_800_000,
    matchGameEndTimestamp: capturedAt.getTime() - 60_000,
    capturedAt,
    prismaClient: prisma,
  });
}

/** How a Dare from January 2 to 10 stands when it is judged at `end`. */
async function judged(
  goal: Extract<DareActivation, { kind: "rank" }>["goal"],
  baseline: Rank,
  end = "2027-01-10T00:00:00.000Z",
) {
  const activation = { kind: "rank", queue: "solo", goal } as const;
  const activatedAt = "2027-01-02T00:00:00.000Z";
  const contract = DareContractSchema.parse({
    ...dareSqlContractCore({ queryHash: HASH, maxEligibleGames: 100 }),
    activation,
    activationSnapshot: {
      version: 1,
      activatedAt,
      targets: [
        {
          kind: "rank",
          targetKey: "T1",
          queue: "solo",
          sourcePuuid: PUUID,
          baseline,
        },
      ],
    },
    targets: [
      {
        key: "T1",
        discordId: "100000000000000001",
        playerId: 1,
        alias: "Player",
        accounts: [{ puuid: PUUID, trackingStartedAt: activatedAt }],
      },
    ],
    serverId: "200000000000000001",
    channelId: "300000000000000001",
    revision: 1,
    activationAt: activatedAt,
    deadlineAt: "2027-01-10T00:00:00.000Z",
    deadlineSpec: { kind: "relative", days: 8 },
    originalText: "Climb",
    plainLanguage: "Climb",
  });
  const evidence = DareSqlEvidenceSchema.parse({
    achieved: false,
    results: [],
    targetDependencies: ["T1"],
    coverage: "complete",
    sourceMatchIds: [],
    queryHash: HASH,
  });
  const result = evaluateRankEvidence(
    contract,
    evidence,
    await currentDareRanks({ ...contract, activation }, new Date(end), prisma),
  );
  return {
    achieved: result.achieved,
    gained: result.rank?.targets[0]?.normalizedDelta,
  };
}

const GAIN_100 = { kind: "gain", normalizedLp: 100 } as const;

beforeEach(async () => {
  await prisma.matchRankHistory.deleteMany();
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("a gain Dare that runs across the yearly reset", () => {
  test("met before the server closed, it stays met whatever is played after", async () => {
    await played("NA1", "2027-01-05T00:00Z", rank("gold", 2, 10, 80));
    const before = await judged(GAIN_100, rank("gold", 4, 10));
    await played("NA1", "2027-01-09T00:00Z", rank("iron", 4, 0, 1));
    const after = await judged(GAIN_100, rank("gold", 4, 10));
    expect([before, after]).toEqual([
      { achieved: true, gained: 200 },
      { achieved: true, gained: 200 },
    ]);
  });

  test("not met before, it cannot be met on the new ladder", async () => {
    await played("NA1", "2027-01-05T00:00Z", rank("gold", 4, 40, 63));
    await played("NA1", "2027-01-09T00:00Z", rank("diamond", 4, 0, 200));
    expect(await judged(GAIN_100, rank("gold", 4, 10))).toEqual({
      achieved: false,
      gained: 30,
    });
  });

  test("each player's own server decides which games count", async () => {
    // Oceania closed at 12:59 UTC on January 6, North America 19 hours later.
    for (const platform of ["OC1", "NA1"]) {
      await prisma.matchRankHistory.deleteMany();
      await played(platform, "2027-01-06T12:00Z", rank("gold", 4, 60, 62));
      await played(platform, "2027-01-06T20:00Z", rank("gold", 3, 10, 66));
      await played(platform, "2027-01-08T20:00Z", rank("iron", 4, 0, 2));
      expect(await judged(GAIN_100, rank("gold", 4, 10))).toEqual(
        platform === "OC1"
          ? { achieved: false, gained: 50 }
          : { achieved: true, gained: 100 },
      );
    }
  });
});

test("reaching a rank is still judged on the rank at the end", async () => {
  await played("NA1", "2027-01-05T00:00Z", rank("gold", 4, 0, 62));
  await played("NA1", "2027-01-09T00:00Z", rank("platinum", 4, 0, 10));
  const goal = { kind: "reach", tier: "platinum", division: 4 } as const;
  expect(await judged(goal, rank("silver", 1, 0))).toMatchObject({
    achieved: true,
  });
});
