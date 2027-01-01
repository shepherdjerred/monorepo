import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
} from "vitest";
import { RiotMatchIdSchema } from "@scout-for-lol/data";
import { z } from "zod";
import { puuidHash } from "#src/league/crawl/crawl-config.ts";
import {
  cleanPersonalMatch,
  encodePersonalMatch,
} from "#src/league/personal/personal-match-document.ts";
import { newPersonalObject } from "#src/league/personal/personal-object-store.ts";
import { withCompactionLock } from "#src/report-lake/compaction-lock.ts";
import { readCurrentBuildDir } from "#src/report-lake/paths.ts";
import {
  runPersonalBuild,
  type PersonalBuildKind,
} from "#src/report-lake/personal/personal-build.ts";
import {
  PERSONAL_LAKE_TABLES,
  personalTableFiles,
  type PersonalLakeTable,
} from "#src/report-lake/personal/personal-lake.ts";
import { withDuckDBConnection } from "#src/reports/duckdb/instance.ts";
import { storeTestUser } from "#src/testing/accounts/stored-user.ts";
import { MemoryPersonalObjects } from "#src/testing/personal/memory-personal-objects.ts";
import {
  personalTestMatch,
  personalTestName,
  personalTestPlayer,
} from "#src/testing/personal/personal-match.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import { testAccountId, testScoutUserId } from "#src/testing/test-ids.ts";

const { prisma } = createTestDatabase("personal-build");
const NOW = new Date("2027-01-01T06:00:00.000Z");
const ANA = personalTestPlayer(0);
const PLAYERS = 16;
const CY = 3;

let lakeDir = "";
let objects = new MemoryPersonalObjects();

function game(number: number) {
  return RiotMatchIdSchema.parse(`EUW1_710000000${number.toString()}`);
}

/** A saved game's file and row; `listed` puts it on Ana's list too. */
async function saved(number: number, listed = true): Promise<string> {
  const match = await personalTestMatch(game(number));
  const object = newPersonalObject(encodePersonalMatch(match));
  await objects.put(object);
  await prisma.personalMatchObject.create({
    data: {
      riotMatchId: game(number),
      objectKey: object.objectKey,
      digest: object.digest,
      storedAt: NOW,
      participantHashes: [puuidHash(ANA)],
    },
  });
  if (listed) await list(number, "personal");
  return object.objectKey;
}

async function list(number: number, store: string): Promise<void> {
  await prisma.personalMatch.create({
    data: { puuid: ANA, riotMatchId: game(number), gameEndAt: NOW, store },
  });
}

async function build(kind: PersonalBuildKind) {
  return await runPersonalBuild(kind, { prisma, objects, lakeDir });
}

const RowSchema = z.record(z.string(), z.unknown());

async function rows(
  table: PersonalLakeTable = "matches",
): Promise<Record<string, unknown>[]> {
  const buildDir = await readCurrentBuildDir(lakeDir);
  if (buildDir === undefined) return [];
  const files = personalTableFiles(buildDir, table);
  if (files.length === 0) return [];
  return await withDuckDBConnection(async (session) => {
    const found = await session.run("SELECT * FROM read_parquet($1)", [
      session.list(files),
    ]);
    return found.map((row) => RowSchema.parse(row));
  });
}

/** How many rows each game has in the published store. */
async function storedGames(): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const row of await rows()) {
    const id = String(row["match_id"]);
    counts[id] = (counts[id] ?? 0) + 1;
  }
  return counts;
}

beforeEach(async () => {
  await prisma.riotAccountPreference.deleteMany();
  await prisma.personalMatchObject.deleteMany();
  await prisma.user.deleteMany();
  objects = new MemoryPersonalObjects();
  lakeDir = await mkdtemp(path.join(tmpdir(), "personal-lake-"));
  const account = testAccountId("7401");
  await storeTestUser(prisma, account);
  await prisma.riotAccountPreference.create({
    data: {
      puuid: ANA,
      ownerId: testScoutUserId(account),
      gameName: "Ana",
      tagLine: "TEST",
      verifiedAt: NOW,
      tracking: { create: { enabled: false } },
    },
  });
});

afterEach(async () => {
  await rm(lakeDir, { recursive: true, force: true });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("the personal store's build", () => {
  test("a fold starts the store, adds new games and then has nothing to do", async () => {
    await saved(1);
    expect(await build("fold")).toEqual({
      kind: "rebuild",
      published: true,
      games: 1,
      unreadable: 0,
    });
    await saved(2);
    expect(await build("fold")).toMatchObject({ kind: "fold", games: 1 });
    expect(await build("fold")).toMatchObject({ published: false, games: 0 });
    expect(await storedGames()).toEqual({
      [game(1)]: PLAYERS,
      [game(2)]: PLAYERS,
    });
  });

  test("reads only files a person's list names", async () => {
    await saved(1);
    await saved(2, false);
    await saved(3, false);
    await list(3, "main");
    for (const kind of ["fold", "rebuild"] as const) {
      await build(kind);
      expect(Object.keys(await storedGames()).toSorted()).toEqual([game(1)]);
    }
  });

  test("a rebuild drops a game that no list holds any more", async () => {
    await saved(1);
    await saved(2);
    await build("fold");
    await prisma.personalMatch.deleteMany({ where: { riotMatchId: game(1) } });
    await build("rebuild");
    expect(Object.keys(await storedGames()).toSorted()).toEqual([game(2)]);
  });

  test("a file cleaned again replaces the old rows at the next fold", async () => {
    await saved(1);
    await saved(2);
    await build("fold");
    expect(JSON.stringify(await rows(), stringify)).toContain(
      personalTestName(CY),
    );

    for (const number of [1, 2]) {
      const cleaned = newPersonalObject(
        encodePersonalMatch(
          cleanPersonalMatch(
            await personalTestMatch(game(number)),
            new Set([puuidHash(personalTestPlayer(CY))]),
          ),
        ),
      );
      await objects.put(cleaned);
      await prisma.personalMatchObject.update({
        where: { riotMatchId: game(number) },
        data: { objectKey: cleaned.objectKey, stagedAt: null },
      });
    }
    expect(await build("fold")).toMatchObject({ kind: "fold", games: 2 });
    for (const table of PERSONAL_LAKE_TABLES) {
      const text = JSON.stringify(await rows(table), stringify);
      expect(text).not.toContain(personalTestName(CY));
      expect(text).not.toContain(personalTestPlayer(CY));
    }
    expect(await storedGames()).toEqual({
      [game(1)]: PLAYERS,
      [game(2)]: PLAYERS,
    });
  });

  test("a stop between publishing and marking doesn't count a game twice", async () => {
    await saved(1);
    await build("fold");
    await prisma.personalMatchObject.updateMany({ data: { stagedAt: null } });
    await build("fold");
    expect(await storedGames()).toEqual({ [game(1)]: PLAYERS });
  });

  test("a missing or broken file is counted and keeps nobody else's game out", async () => {
    await saved(1);
    objects.files.delete(await saved(2));
    objects.files.set(await saved(3), new TextEncoder().encode("broken"));
    await saved(4);
    expect(await build("fold")).toMatchObject({ games: 2, unreadable: 2 });
    expect(await build("fold")).toEqual({
      kind: "fold",
      published: false,
      games: 0,
      unreadable: 2,
    });
    expect(Object.keys(await storedGames()).toSorted()).toEqual([
      game(1),
      game(4),
    ]);
  });

  test("a rebuild keeps the published store when most files are gone", async () => {
    for (const number of [1, 2, 3]) await saved(number);
    await build("fold");
    const before = await readCurrentBuildDir(lakeDir);
    const [kept] = objects.files;
    objects.files.clear();
    await expect(build("rebuild")).rejects.toThrow("Only 0 of 3 saved files");
    if (kept !== undefined) objects.files.set(...kept);
    await expect(build("rebuild")).rejects.toThrow("Only 1 of 3 saved files");
    expect(await readCurrentBuildDir(lakeDir)).toBe(before);
    expect(Object.keys(await storedGames())).toHaveLength(3);

    await prisma.personalMatch.deleteMany();
    expect(await build("rebuild")).toMatchObject({ published: true, games: 0 });
  });

  test("a file that never comes holds up no main build, and a stop ends the wait", async () => {
    await saved(1);
    const reading = Promise.withResolvers<boolean>();
    const stop = new AbortController();
    objects.read = async (_objectKey, abortSignal) => {
      const stopped = Promise.withResolvers<never>();
      abortSignal?.addEventListener("abort", () => {
        stopped.reject(abortSignal.reason);
      });
      reading.resolve(true);
      return await stopped.promise;
    };
    const personal = runPersonalBuild("fold", {
      prisma,
      objects,
      lakeDir,
      abortSignal: stop.signal,
    });
    await reading.promise;
    expect(await withCompactionLock(async () => await Promise.resolve(1))).toBe(
      1,
    );
    stop.abort(new Error("out of time"));
    await expect(personal).rejects.toThrow("out of time");
    expect(await readCurrentBuildDir(lakeDir)).toBeUndefined();
  });

  test("a bucket that doesn't answer leaves the published store as it was", async () => {
    await saved(1);
    await build("fold");
    const before = await readCurrentBuildDir(lakeDir);
    objects.read = () => Promise.reject(new Error("bucket down"));
    await expect(build("rebuild")).rejects.toThrow("bucket down");
    expect(await readCurrentBuildDir(lakeDir)).toBe(before);
    expect(await storedGames()).toEqual({ [game(1)]: PLAYERS });
  });

  test("waits while a main build runs, and a main build doesn't wait for all of it", async () => {
    await saved(1);
    const order: string[] = [];
    const main = Promise.withResolvers<boolean>();
    const running = withCompactionLock(async () => {
      await main.promise;
      order.push("main");
    });
    const personal = (async () => {
      await build("fold");
      order.push("personal");
    })();
    main.resolve(true);
    await Promise.all([running, personal]);
    expect(order).toEqual(["main", "personal"]);
  });
});

function stringify(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value;
}
