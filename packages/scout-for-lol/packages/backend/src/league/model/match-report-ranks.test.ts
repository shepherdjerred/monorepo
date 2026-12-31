import {
  LeaguePuuidSchema,
  PlayerConfigEntrySchema,
  RankSchema,
  RawMatchSchema,
  RiotMatchIdSchema,
  type Player,
  type Rank,
} from "@scout-for-lol/data";
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { matchReportRanks } from "#src/league/model/match-report-ranks.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";

const { prisma } = createTestDatabase("match-report-ranks-test");
const fixture = RawMatchSchema.parse(
  await Bun.file(
    new URL("../../../../../testdata/rift.json", import.meta.url),
  ).json(),
);
const PUUID = LeaguePuuidSchema.parse(fixture.info.participants[0]?.puuid);
const HOUR = 3_600_000;

function rank(tier: Rank["tier"], division: number, lp: number, wins = 60) {
  return RankSchema.parse({ tier, division, lp, wins, losses: 40 });
}

/** The game this report is for, ended at `endedAt`, just now unless told. */
function report(after: Rank, endedAt = new Date()) {
  const player: Player = {
    config: PlayerConfigEntrySchema.parse({
      alias: "Report player",
      league: { leagueAccount: { puuid: PUUID, region: "AMERICA_NORTH" } },
    }),
    ranks: { solo: after, flex: undefined, ranked5s: undefined },
  };
  return {
    players: [player],
    queue: "solo" as const,
    matchData: {
      ...fixture,
      info: { ...fixture.info, gameEndTimestamp: endedAt.getTime() },
    },
  };
}

async function earlierGame(rankAfter: Rank, endedAt: Date) {
  await prisma.matchRankHistory.create({
    data: {
      matchId: RiotMatchIdSchema.parse("NA1_1"),
      puuid: PUUID,
      queueType: "solo",
      rankAfter: JSON.stringify(rankAfter),
      matchGameEndAt: endedAt,
      capturedAt: endedAt,
    },
  });
}

beforeEach(async () => {
  await prisma.matchRankHistory.deleteMany();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("matchReportRanks", () => {
  test("a first ranked game has only its new rank", async () => {
    const after = rank("gold", 4, 20);
    const ranks = await matchReportRanks(report(after), prisma);
    expect(ranks.get(PUUID)).toEqual({ before: undefined, after });
  });

  test("the change runs from the last recorded rank, not the stored one", async () => {
    const before = rank("diamond", 1, 99);
    const after = rank("master", 1, 20, 61);
    // Clear of every reset, whatever day the test runs on.
    const endedAt = new Date("2026-09-10T20:00:00Z");
    await earlierGame(before, new Date(endedAt.getTime() - HOUR));
    const input = report(after, endedAt);
    await prisma.matchRankHistory.create({
      data: {
        matchId: input.matchData.metadata.matchId,
        puuid: PUUID,
        queueType: "solo",
        rankBefore: JSON.stringify(rank("diamond", 3, 10, 50)),
        rankAfter: JSON.stringify(after),
        matchGameEndAt: endedAt,
        capturedAt: endedAt,
      },
    });
    const ranks = await matchReportRanks(input, prisma);
    expect(ranks.get(PUUID)).toEqual({ before, after });
  });

  test("the first game after a reset has only its new rank", async () => {
    const before = rank("emerald", 2, 40, 6);
    const after = rank("iron", 1, 0, 6);
    const endedAt = new Date("2027-01-09T20:00:00Z");
    await earlierGame(before, new Date("2027-01-05T20:00:00Z"));
    const input = report(after, endedAt);
    const { matchId } = input.matchData.metadata;
    await prisma.matchRankHistory.create({
      data: {
        matchId,
        puuid: PUUID,
        queueType: "solo",
        rankBefore: JSON.stringify(before),
        rankAfter: JSON.stringify(after),
        matchGameEndAt: endedAt,
        capturedAt: endedAt,
      },
    });
    const captured = new Map<string, { before: Rank; after: Rank }>([
      [PUUID, { before, after }],
    ]);
    for (const known of [undefined, captured]) {
      const ranks = await matchReportRanks(
        { ...input, captured: known },
        prisma,
      );
      expect(ranks.get(PUUID)).toEqual({ before: undefined, after });
    }
  });
});
