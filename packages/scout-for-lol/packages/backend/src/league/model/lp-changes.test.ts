import {
  LeaguePuuidSchema,
  RiotMatchIdSchema,
  type LeaguePuuid,
} from "@scout-for-lol/data";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { loadLpChanges } from "#src/league/model/lp-changes.ts";
import { rankChanges } from "#src/report-lake/rank-changes/rank-change-rows.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import { testPuuid } from "#src/testing/test-ids.ts";

const { prisma } = createTestDatabase("lp-changes-test");

const FIRST = LeaguePuuidSchema.parse(testPuuid("lp-changes-a"));
const SECOND = LeaguePuuidSchema.parse(testPuuid("lp-changes-b"));
const HOUR = 3_600_000;
const START = Date.UTC(2026, 8, 1);

function at(hour: number): Date {
  return new Date(START + hour * HOUR);
}

/** The game that ended at `hour`, captured then unless told otherwise. */
function game(
  hour: number,
  lp: number | null,
  extra: {
    puuid?: LeaguePuuid;
    queueType?: string;
    capturedHour?: number;
    endless?: boolean;
  } = {},
) {
  return {
    matchId: RiotMatchIdSchema.parse(
      `NA1_${(8_000_000_000 + hour).toString()}`,
    ),
    puuid: extra.puuid ?? FIRST,
    queueType: extra.queueType ?? "solo",
    rankAfter:
      lp === null
        ? null
        : JSON.stringify({
            tier: "gold",
            division: 4,
            lp,
            wins: 10 + (extra.capturedHour ?? hour),
            losses: 0,
          }),
    matchGameEndAt: extra.endless === true ? null : at(hour),
    capturedAt: at(extra.capturedHour ?? hour),
  };
}

async function changes(from: number, to?: number) {
  const games = await loadLpChanges(
    {
      puuids: [FIRST, SECOND],
      queues: ["solo", "flex"],
      from: at(from),
      ...(to === undefined ? {} : { to: at(to) }),
    },
    prisma,
  );
  return games
    .map((row) => [row.playedAt.getTime() - START, row.queueType, row.lpChange])
    .map(([ms, queue, change]) => [Number(ms) / HOUR, queue, change])
    .toSorted((left, right) => Number(left[0]) - Number(right[0]));
}

beforeEach(async () => {
  await prisma.matchRankHistory.deleteMany();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("loadLpChanges", () => {
  test("the first game of a period changes from the game before it", async () => {
    await prisma.matchRankHistory.createMany({
      data: [
        game(1, 10),
        game(2, 40),
        game(3, null),
        game(10, 60),
        game(11, 45),
        game(10, 5, { queueType: "flex", puuid: SECOND }),
      ],
    });
    expect(await changes(10)).toEqual([
      [10, "solo", 20],
      [10, "flex", null],
      [11, "solo", -15],
    ]);
    expect(await changes(2, 3)).toEqual([
      [2, "solo", 30],
      [3, "solo", null],
    ]);
  });

  test("a rank captured after the game that follows the period is unknown", async () => {
    await prisma.matchRankHistory.createMany({
      data: [game(1, 10), game(2, 70, { capturedHour: 5 }), game(4, 70)],
    });
    expect(await changes(2, 2)).toEqual([[2, "solo", null]]);
    expect(await changes(4)).toEqual([[4, "solo", 60]]);
  });

  test("finds the last rank captured in time, behind a run of late ones", async () => {
    // Scout was down for games 2 to 7 and recorded them all after the last.
    await prisma.matchRankHistory.createMany({
      data: [
        game(1, 10),
        ...[2, 3, 4, 5, 6, 7].map((hour) =>
          game(hour, 80, { capturedHour: 8 }),
        ),
      ],
    });
    expect(await changes(7, 7)).toEqual([[7, "solo", 70]]);
  });

  test("gives the changes the whole history gives, in one query", async () => {
    // Late captures, unranked games and records with no end, on a fixed
    // pattern, over two accounts and two queues.
    const records = Array.from({ length: 400 }, (_, hour) =>
      game(hour, hour % 11 === 0 ? null : (hour * 37) % 100, {
        puuid: hour % 3 === 0 ? SECOND : FIRST,
        queueType: hour % 5 === 0 ? "flex" : "solo",
        capturedHour: hour % 7 === 0 ? hour + 9 : hour,
        endless: hour % 13 === 0,
      }),
    );
    await prisma.matchRankHistory.createMany({ data: records });
    const stored = await prisma.matchRankHistory.findMany();
    const whole = [FIRST, SECOND].flatMap((puuid) =>
      rankChanges(stored.filter((record) => record.puuid === puuid)),
    );

    const query = vi.spyOn(prisma, "$queryRaw");
    for (const [from, to] of [
      [0, undefined],
      [150, undefined],
      [120, 260],
    ]) {
      query.mockClear();
      const games = await loadLpChanges(
        {
          puuids: [FIRST, SECOND],
          queues: ["solo", "flex"],
          from: at(from ?? 0),
          ...(to === undefined ? {} : { to: at(to) }),
        },
        prisma,
      );
      expect(query).toHaveBeenCalledTimes(1);
      const inPeriod = new Set(games.map((row) => row.matchId));
      expect(games.length).toBeGreaterThan(100);
      const known = games.filter((row) => row.lpChange !== null);
      expect(
        Object.fromEntries(known.map((row) => [row.matchId, row.lpChange])),
      ).toEqual(
        Object.fromEntries(
          whole
            .filter(({ record }) => inPeriod.has(record.matchId))
            .map(({ record, lpChange }) => [record.matchId, lpChange]),
        ),
      );
    }
  });
});
