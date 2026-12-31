import {
  LeaguePuuidSchema,
  PlayerConfigEntrySchema,
  RankSchema,
  RiotMatchIdSchema,
  type Player,
  type Rank,
} from "@scout-for-lol/data";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { loadRawMatchFixture } from "#src/testing/report-lake/raw-capture-fixtures.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";

const capture = vi.hoisted(() => vi.fn());
vi.mock("@sentry/bun", async (original) => ({
  ...(await original()),
  captureException: capture,
}));
const { matchReportRanks } =
  await import("#src/league/model/match-report-ranks.ts");

const { prisma } = createTestDatabase("match-report-ranks-test");
const fixture = await loadRawMatchFixture();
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

async function earlierGame(
  rankAfter: Rank | "unreadable",
  endedAt: Date,
  queueType = "solo",
) {
  await prisma.matchRankHistory.create({
    data: {
      matchId: RiotMatchIdSchema.parse("NA1_1"),
      puuid: PUUID,
      queueType,
      rankAfter: JSON.stringify(rankAfter),
      matchGameEndAt: endedAt,
      capturedAt: endedAt,
    },
  });
}

/** Clear of every reset, whatever day the test runs on. */
const PLAYED = new Date("2026-09-10T20:00:00Z");

/** A report on a game whose new rank is already recorded. */
async function recordedReport(after: Rank, endedAt = PLAYED) {
  const input = report(after, endedAt);
  await prisma.matchRankHistory.create({
    data: {
      matchId: input.matchData.metadata.matchId,
      puuid: PUUID,
      queueType: input.queue,
      rankAfter: JSON.stringify(after),
      matchGameEndAt: endedAt,
      capturedAt: endedAt,
    },
  });
  return input;
}

beforeEach(async () => {
  capture.mockReset();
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
    const endedAt = PLAYED;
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

describe("the change a report states", () => {
  test.each([
    ["a promotion", rank("gold", 1, 90), rank("platinum", 4, 12, 61)],
    ["a demotion", rank("gold", 4, 0), rank("silver", 1, 75, 61)],
    ["a loss in Master", rank("master", 1, 0), rank("diamond", 1, 75, 61)],
    ["a cutoff", rank("master", 1, 400), rank("grandmaster", 1, 420, 61)],
  ])("%s runs from the rank before it", async (_name, before, after) => {
    await earlierGame(before, new Date(PLAYED.getTime() - HOUR));
    const ranks = await matchReportRanks(await recordedReport(after), prisma);
    expect(ranks.get(PUUID)).toEqual({ before, after });
    expect(capture).not.toHaveBeenCalled();
  });

  test("a Solo game is not measured from a Flex rank", async () => {
    const flexAt = new Date(PLAYED.getTime() - HOUR);
    await earlierGame(rank("emerald", 2, 40), flexAt, "flex");
    const after = rank("gold", 4, 20, 61);
    const ranks = await matchReportRanks(await recordedReport(after), prisma);
    expect(ranks.get(PUUID)).toEqual({ before: undefined, after });
  });
});

describe("a report whose LP cannot be looked up", () => {
  const after = rank("gold", 4, 20, 61);
  const newRankOnly = new Map([[PUUID, { before: undefined, after }]]);

  test("an unreadable earlier rank stops it, naming the record and the match", async () => {
    await earlierGame("unreadable", new Date(PLAYED.getTime() - HOUR));
    const input = await recordedReport(after);
    await expect(matchReportRanks(input, prisma)).rejects.toThrow(
      "unreadable rankAfter",
    );
    expect(capture).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: expect.stringMatching(
          /MatchRankHistory record \d+ \(match NA1_\w+\) has an unreadable rankAfter\. To repair it, .* set it to NULL/u,
        ),
      }),
      {
        tags: {
          source: "match-report-lp-change",
          matchId: input.matchData.metadata.matchId,
        },
      },
    );
  });

  test("a query that fails or hangs costs it the LP and is reported", async () => {
    const input = {
      ...(await recordedReport(after)),
      captured: new Map([[PUUID, { before: undefined, after }]]),
    };
    await prisma.$executeRaw`ALTER TABLE "MatchRankHistory" RENAME TO "Away"`;
    try {
      expect(await matchReportRanks(input, prisma)).toEqual(newRankOnly);
    } finally {
      await prisma.$executeRaw`ALTER TABLE "Away" RENAME TO "MatchRankHistory"`;
    }
    expect(capture).toHaveBeenCalledTimes(1);

    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`LOCK TABLE "MatchRankHistory" IN ACCESS EXCLUSIVE MODE`;
        expect(await matchReportRanks(input, prisma)).toEqual(newRankOnly);
      },
      { timeout: 20_000 },
    );
    expect(capture).toHaveBeenCalledTimes(2);
    expect(capture).toHaveBeenLastCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("statement timeout"),
      }),
      expect.anything(),
    );
  }, 30_000);
});
