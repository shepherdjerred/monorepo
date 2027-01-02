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
import type { ScoutPersonalStoreJobKind } from "@scout-for-lol/temporal/personal-store-contracts";
import { savePersonalMatch } from "#src/league/personal/personal-save.ts";
import { registry } from "#src/metrics/registry.ts";
import { readCurrentBuildDir } from "#src/report-lake/paths.ts";
import { runPersonalStoreJob } from "#src/report-lake/personal/personal-store-job.ts";
import { storeTestUser } from "#src/testing/accounts/stored-user.ts";
import {
  MemoryPersonalObjects,
  personalTestMatch,
  personalTestPlayer,
} from "#src/testing/personal/personal-fixtures.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import { testAccountId, testScoutUserId } from "#src/testing/test-ids.ts";

const { prisma } = createTestDatabase("personal-store-job");
const SAVED_AT = new Date("2027-01-01T06:00:00.000Z");
const ANA = { puuid: personalTestPlayer(0), claimId: "ana-pass" };
const GAME = RiotMatchIdSchema.parse("EUW1_7100000001");

let lakeDir = "";
let objects = new MemoryPersonalObjects();

async function run(
  kind: ScoutPersonalStoreJobKind,
  minutes = 0,
  abortSignal = new AbortController().signal,
) {
  await runPersonalStoreJob(kind, abortSignal, {
    abortSignal,
    prisma,
    objects,
    lakeDir,
    now: () => new Date(SAVED_AT.getTime() + minutes * 60_000),
  });
}

/** One series of a metric, or undefined while nothing has reported it. */
async function metric(
  name: string,
  labels: Record<string, string>,
): Promise<number | undefined> {
  const found = await registry.getSingleMetric(name)?.get();
  return found?.values.find((value) =>
    Object.entries(labels).every(([key, label]) => value.labels[key] === label),
  )?.value;
}

beforeEach(async () => {
  registry.resetMetrics();
  await prisma.riotAccountPreference.deleteMany();
  await prisma.personalMatchObject.deleteMany();
  await prisma.personalObjectDeletion.deleteMany();
  await prisma.user.deleteMany();
  objects = new MemoryPersonalObjects();
  lakeDir = await mkdtemp(path.join(tmpdir(), "personal-store-job-"));
  const account = testAccountId("7501");
  await storeTestUser(prisma, account);
  await prisma.riotAccountPreference.create({
    data: {
      puuid: ANA.puuid,
      ownerId: testScoutUserId(account),
      gameName: "Ana",
      tagLine: "TEST",
      verifiedAt: SAVED_AT,
      tracking: {
        create: {
          enabled: true,
          enabledAt: SAVED_AT,
          answeredAt: SAVED_AT,
          claimId: ANA.claimId,
          claimedUntil: SAVED_AT,
        },
      },
    },
  });
  await savePersonalMatch({
    prisma,
    objects,
    claim: ANA,
    matchId: GAME,
    raw: await personalTestMatch(GAME),
    now: () => SAVED_AT,
  });
});

afterEach(async () => {
  await rm(lakeDir, { recursive: true, force: true });
});

afterAll(async () => {
  await prisma.$disconnect();
});

const problem = async (name: string) =>
  await metric("scout_personal_store_problems", { problem: name });

describe("a personal store job", () => {
  test.each(["fold", "rebuild"] as const)(
    "%s publishes the store and says when, and what it couldn't read",
    async (kind) => {
      await run(kind);
      expect(await readCurrentBuildDir(lakeDir)).toBeDefined();
      expect(
        await metric("scout_personal_store_last_success_timestamp_seconds", {
          kind,
        }),
      ).toBe(SAVED_AT.getTime() / 1000);
      expect(
        await metric("scout_personal_store_unreadable_games", { kind }),
      ).toBe(0);
    },
  );

  test("a sweep deletes what nobody keeps", async () => {
    await prisma.riotAccountPreference.deleteMany();
    await run("sweep", 61);
    await run("sweep", 64);
    expect(objects.files.size).toBe(0);
  });

  test("a check reports every count, 0 included", async () => {
    objects.files.set("personal/v1/games/lost.json.zst", new Uint8Array());
    await run("check");
    expect(await problem("filesWithoutName")).toBe(1);
    expect(await problem("trackingWithoutOwner")).toBe(0);
    expect(await problem("neededFilesQueued")).toBe(0);
    expect(await problem("timelinesKeptTooLong")).toBe(0);
  });

  test("a fold that is stopped at its end reports nothing", async () => {
    await run("fold");
    registry.resetMetrics();
    const stopped = AbortSignal.abort(new Error("out of time"));
    await expect(run("fold", 0, stopped)).rejects.toThrow("out of time");
    expect(
      await metric("scout_personal_store_unreadable_games", { kind: "fold" }),
    ).toBeUndefined();
  });

  test("a check that is stopped goes no further, and reports nothing", async () => {
    const stop = new AbortController();
    const listed: string[] = [];
    objects.list = async function* (prefix) {
      listed.push(prefix);
      stop.abort(new Error("out of time"));
      yield await Promise.resolve({
        key: "personal/v1/games/lost.json.zst",
        lastModified: SAVED_AT,
      });
    };
    await expect(run("check", 0, stop.signal)).rejects.toThrow("out of time");
    expect(listed).toEqual(["personal/v1/timelines/"]);
    expect(await problem("filesWithoutName")).toBeUndefined();
    expect(
      await metric("scout_personal_store_last_success_timestamp_seconds", {
        kind: "check",
      }),
    ).toBeUndefined();
    expect(
      await metric("scout_personal_store_failures_total", { kind: "check" }),
    ).toBe(1);
  });

  test("a failed job counts as one, and not as a success", async () => {
    await prisma.riotAccountPreference.deleteMany();
    await run("sweep", 61);
    objects.beforeDelete = () => Promise.reject(new Error("bucket down"));
    await expect(run("sweep", 64)).rejects.toThrow("couldn't be deleted");
    expect(
      await metric("scout_personal_store_failures_total", { kind: "sweep" }),
    ).toBe(1);
    expect(
      await metric("scout_personal_store_last_success_timestamp_seconds", {
        kind: "sweep",
      }),
    ).toBe(SAVED_AT.getTime() / 1000 + 61 * 60);
  });
});
