import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import {
  LeaguePuuidSchema,
  RiotMatchIdSchema,
  type LeaguePuuid,
  type Rank,
} from "@scout-for-lol/data";
import { mockClient } from "aws-sdk-client-mock";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { z } from "zod";
import {
  runReportLakeFold,
  runReportLakeRebuild,
} from "#src/report-lake/compactor.ts";
import { readCurrentBuildDir } from "#src/report-lake/paths.ts";
import { writeRankChangesParquet } from "#src/report-lake/rank-changes/write-rank-changes.ts";
import { withDuckDBConnection } from "#src/reports/duckdb/instance.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import { testPuuid } from "#src/testing/test-ids.ts";

const { prisma } = createTestDatabase("rank-changes-test");
const s3Mock = mockClient(S3Client);
const FIRST = LeaguePuuidSchema.parse(testPuuid("rank-changes-a"));
const SECOND = LeaguePuuidSchema.parse(testPuuid("rank-changes-b"));
const HOUR = 3_600_000;
const START = Date.UTC(2026, 2, 1);

const RowSchema = z.object({
  match_id: z.string(),
  puuid: z.string(),
  queue: z.string(),
  lp_change: z.number(),
});

let dir = "";

beforeEach(async () => {
  s3Mock.reset();
  s3Mock.on(ListObjectsV2Command).resolves({ Contents: [] });
  await prisma.matchRankHistory.deleteMany();
  dir = await mkdtemp(path.join(tmpdir(), "rank-changes-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

afterAll(async () => {
  await prisma.$disconnect();
});

function matchId(hour: number) {
  return RiotMatchIdSchema.parse(`NA1_${(8_000_000_000 + hour).toString()}`);
}

function rankJson(lp: number, games: number): string {
  const rank: Rank = {
    tier: "gold",
    division: 4,
    lp,
    wins: games,
    losses: 0,
  };
  return JSON.stringify(rank);
}

function history(
  puuid: LeaguePuuid,
  hour: number,
  lp: number,
  capturedHour = hour,
) {
  return {
    matchId: matchId(hour),
    puuid,
    queueType: "solo",
    rankBefore: null,
    rankAfter: rankJson(lp, 10 + hour),
    matchGameCreationAt: new Date(START + (hour - 1) * HOUR),
    matchGameEndAt: new Date(START + hour * HOUR),
    capturedAt: new Date(START + capturedHour * HOUR),
  };
}

async function readRows(buildDir: string) {
  return await withDuckDBConnection(async (session) => {
    const rows = await session.run(
      "SELECT match_id, puuid, queue, lp_change FROM read_parquet($1) ORDER BY puuid, match_id",
      [path.join(buildDir, "rank_changes", "*.parquet")],
    );
    return rows.map((row) => RowSchema.parse(row));
  });
}

async function fileNames(buildDir: string): Promise<string[]> {
  return await readdir(path.join(buildDir, "rank_changes"));
}

describe("writeRankChangesParquet", () => {
  test("writes every account's changes, across record pages", async () => {
    // Interleaved inserts, so ids do not follow accounts, over 1,000 records.
    const hours = Array.from({ length: 600 }, (_, index) => index);
    await prisma.matchRankHistory.createMany({
      data: hours.flatMap((hour) => [
        history(FIRST, hour, hour % 90),
        history(SECOND, hour, 50),
      ]),
    });
    expect(await writeRankChangesParquet({ prisma, buildDir: dir })).toBe(1198);

    const rows = await readRows(dir);
    const ofFirst = rows.filter((row) => row.puuid === FIRST);
    expect(ofFirst).toHaveLength(599);
    expect(ofFirst.reduce((sum, row) => sum + row.lp_change, 0)).toBe(599 % 90);
    const ofSecond = rows.filter((row) => row.puuid === SECOND);
    expect(ofSecond).toHaveLength(599);
    expect(ofSecond.every((row) => row.lp_change === 0)).toBe(true);
    expect(await readdir(dir)).toEqual(["rank_changes"]);
  });

  test("derives every change again, so a correction is never missed", async () => {
    // Another account's record is newer than the correction, and the count and
    // the highest id stay the same.
    await prisma.matchRankHistory.createMany({
      data: [
        history(FIRST, 1, 10),
        history(FIRST, 2, 30),
        history(SECOND, 9, 10),
      ],
    });
    expect(await writeRankChangesParquet({ prisma, buildDir: dir })).toBe(1);
    await prisma.matchRankHistory.updateMany({
      where: { matchId: matchId(2) },
      data: {
        rankAfter: rankJson(99, 12),
        capturedAt: new Date(START + 3 * HOUR),
      },
    });
    expect(await writeRankChangesParquet({ prisma, buildDir: dir })).toBe(1);
    expect(await fileNames(dir)).toEqual(["v1.parquet"]);
    expect(await readRows(dir)).toMatchObject([{ lp_change: 89 }]);
  });

  test("writes an empty file when nothing is recorded", async () => {
    expect(await writeRankChangesParquet({ prisma, buildDir: dir })).toBe(0);
    expect(await fileNames(dir)).toEqual(["v1.parquet"]);
    expect(await readRows(dir)).toEqual([]);
  });

  test("stops when canceled and leaves the linked file alone", async () => {
    await prisma.matchRankHistory.createMany({
      data: [history(FIRST, 1, 10), history(FIRST, 2, 30)],
    });
    await writeRankChangesParquet({ prisma, buildDir: dir });
    await prisma.matchRankHistory.create({ data: history(FIRST, 3, 50) });
    const controller = new AbortController();
    const reason = new Error("attempt canceled");
    const aggregate = vi
      .spyOn(prisma.matchRankHistory, "findMany")
      .mockImplementationOnce(() => {
        controller.abort(reason);
        throw reason;
      });
    try {
      await expect(
        writeRankChangesParquet({
          prisma,
          buildDir: dir,
          abortSignal: controller.signal,
        }),
      ).rejects.toThrow("attempt canceled");
    } finally {
      aggregate.mockRestore();
    }
    expect(await readdir(dir)).toEqual(["rank_changes"]);
    expect(await readRows(dir)).toHaveLength(1);
  });
});

describe("rank_changes in a published lake", () => {
  test("a fold picks up a late record and holds the same rows as a rebuild", async () => {
    await prisma.matchRankHistory.createMany({
      data: [history(FIRST, 1, 10), history(FIRST, 3, 50)],
    });
    await runReportLakeRebuild({ prisma, lakeDir: dir });
    const first = await readCurrentBuildDir(dir);
    if (first === undefined) throw new Error("no build was published");
    expect(await readRows(first)).toMatchObject([{ lp_change: 40 }]);

    // The game between them is saved last, and one before both is saved with
    // the rank from after them.
    await prisma.matchRankHistory.create({ data: history(FIRST, 2, 35) });
    await prisma.matchRankHistory.create({ data: history(FIRST, 0, 50, 4) });
    await runReportLakeFold({ prisma, lakeDir: dir });
    const folded = await readCurrentBuildDir(dir);
    if (folded === undefined) throw new Error("no fold was published");
    const rows = await readRows(folded);
    expect(rows).toMatchObject([
      { match_id: matchId(2), lp_change: 25 },
      { match_id: matchId(3), lp_change: 15 },
    ]);
    // Builds share files by hardlink, so the older one must be untouched.
    expect(await readRows(first)).toMatchObject([{ lp_change: 40 }]);

    await runReportLakeRebuild({ prisma, lakeDir: dir });
    const rebuilt = await readCurrentBuildDir(dir);
    if (rebuilt === undefined) throw new Error("no rebuild was published");
    expect(await readRows(rebuilt)).toEqual(rows);
  });
});
