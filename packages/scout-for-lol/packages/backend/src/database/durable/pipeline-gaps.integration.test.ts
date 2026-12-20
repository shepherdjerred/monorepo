import {
  RiotMatchIdSchema,
  type RiotMatchId,
} from "@scout-for-lol/domain/identity/brands.ts";
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { ReceiptKindSchema } from "@scout-for-lol/domain/match-processing/states.ts";
import {
  countUnmintedLivePostmatchMatches,
  observationLag,
  oldestReadyNotificationIntentAt,
} from "#src/database/durable/pipeline-gaps.ts";
import {
  HOUR_MS,
  MINUTE_MS,
  clearGapTables,
  seedIntent,
  seedOwedMatch,
  seedReceipt,
  seedRecoveryBatch,
  type OwedMatch,
} from "#src/database/durable/pipeline-gaps.test-fixtures.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import { testPuuid } from "#src/testing/test-ids.ts";

/**
 * The gap reads against a real Postgres.
 *
 * Each is raw SQL whose whole value is its predicate: a gauge built on a query
 * that matched too much pages on healthy traffic, and one that matched too
 * little is the silence the prod outage fell through. So every exclusion is
 * pinned by a row that it, and only it, keeps out.
 */

const { prisma } = createTestDatabase("durable-pipeline-gaps");

afterAll(async () => {
  await prisma.$disconnect();
});

const NOW = Date.now();
const RENDER_RECEIPT = ReceiptKindSchema.parse(
  "v2-notification-render-postmatch",
);
const SILENT_RECEIPT = ReceiptKindSchema.parse(
  "v2-notification-silent-postmatch",
);

beforeEach(async () => {
  await clearGapTables(prisma);
});

function owed(
  matchId: RiotMatchId,
  overrides: Partial<OwedMatch> = {},
): OwedMatch {
  return {
    matchId,
    observedAt: new Date(NOW - 2 * HOUR_MS),
    completedAt: new Date(NOW - HOUR_MS),
    ...overrides,
  };
}

async function unminted(): Promise<number> {
  return await countUnmintedLivePostmatchMatches(prisma, {
    silentReceiptKinds: [SILENT_RECEIPT, RENDER_RECEIPT],
    observedSince: new Date(NOW - 6 * HOUR_MS),
    settledBefore: new Date(NOW - 15 * MINUTE_MS),
  });
}

describe("countUnmintedLivePostmatchMatches", () => {
  test("counts a finished live V2 match that is owed a report and has none", async () => {
    await seedOwedMatch(prisma, owed(RiotMatchIdSchema.parse("NA1_9301")));
    await seedOwedMatch(prisma, owed(RiotMatchIdSchema.parse("NA1_9302")));
    expect(await unminted()).toBe(2);
  });

  test("does not count a match whose postmatch intent was minted", async () => {
    await seedOwedMatch(prisma, owed(RiotMatchIdSchema.parse("NA1_9311")));
    await seedIntent(prisma, {
      key: "postmatch:NA1_9311",
      matchId: RiotMatchIdSchema.parse("NA1_9311"),
      state: "pending",
      createdAt: new Date(NOW - HOUR_MS),
    });
    expect(await unminted()).toBe(0);
  });

  test("does not count an opted-out-only match, but still counts an eligible shared participant", async () => {
    const matchId = RiotMatchIdSchema.parse("NA1_9351");
    const accountPuuid = testPuuid(matchId);
    await seedOwedMatch(prisma, owed(matchId));
    expect(await unminted()).toBe(1);
    await prisma.riotAccountPreference.create({
      data: {
        puuid: accountPuuid,
        gameName: "Local test",
        tagLine: "TEST",
        createdAt: new Date(NOW - 3 * HOUR_MS),
        verifiedAt: new Date(NOW - 3 * HOUR_MS),
        updatedAt: new Date(NOW - 2 * HOUR_MS),
        matchNotificationsEnabled: false,
      },
    });
    expect(await unminted()).toBe(0);
    const account = await prisma.account.findFirstOrThrow({
      where: { puuid: accountPuuid },
    });
    const sharedPuuid = testPuuid("NA1_9351-shared");
    await prisma.account.create({
      data: {
        alias: "shared participant",
        puuid: sharedPuuid,
        region: account.region,
        playerId: account.playerId,
        serverId: account.serverId,
        creatorDiscordId: account.creatorDiscordId,
        createdTime: account.createdTime,
        updatedTime: account.updatedTime,
      },
    });
    await prisma.matchTrackedAccount.create({
      data: {
        riotMatchId: matchId,
        puuid: sharedPuuid,
        cursorAdvancedAt: new Date(NOW - HOUR_MS),
      },
    });
    expect(await unminted()).toBe(1);
    await prisma.riotAccountPreference.create({
      data: {
        puuid: sharedPuuid,
        gameName: "Shared test",
        tagLine: "TEST",
        verifiedAt: new Date(NOW),
        matchNotificationsEnabled: false,
      },
    });
    expect(await unminted()).toBe(0);
    await prisma.riotAccountPreference.update({
      where: { puuid: accountPuuid },
      data: { matchNotificationsEnabled: true },
    });
    // Re-enabling now cannot retroactively make this skipped match owed.
    expect(await unminted()).toBe(0);
    await prisma.riotAccountPreference.update({
      where: { puuid: accountPuuid },
      data: { updatedAt: new Date(NOW - 2 * HOUR_MS) },
    });
    // An enabled preference predating completion still detects missing work.
    expect(await unminted()).toBe(1);
  });

  test("does not count a match whose subscription was updated after match completion", async () => {
    const matchId = RiotMatchIdSchema.parse("NA1_9361");
    await seedOwedMatch(
      prisma,
      owed(matchId, {
        subscription: {
          updatedTime: new Date(NOW),
        },
      }),
    );
    expect(await unminted()).toBe(0);
  });

  test("a prematch intent is not a report", async () => {
    await seedOwedMatch(prisma, owed(RiotMatchIdSchema.parse("NA1_9312")));
    await seedIntent(prisma, {
      key: "prematch:NA1_9312",
      matchId: RiotMatchIdSchema.parse("NA1_9312"),
      state: "pending",
      kind: "prematch",
      createdAt: new Date(NOW - HOUR_MS),
    });
    expect(await unminted()).toBe(1);
  });

  test("does not count a match whose cursors have only partly advanced", async () => {
    // The core advances accounts one at a time. A match with any account
    // still unadvanced is mid-run, and the last advance time of the others
    // says nothing about whether the mint has happened.
    await seedOwedMatch(prisma, owed(RiotMatchIdSchema.parse("NA1_9314")));
    await prisma.matchTrackedAccount.create({
      data: {
        riotMatchId: RiotMatchIdSchema.parse("NA1_9314"),
        puuid: testPuuid("NA1_9314-second"),
        cursorAdvancedAt: null,
      },
    });
    expect(await unminted()).toBe(0);
  });

  test.each([SILENT_RECEIPT, RENDER_RECEIPT])(
    "does not count a match carrying the silent backfill receipt %s",
    async (kind) => {
      await seedOwedMatch(prisma, owed(RiotMatchIdSchema.parse("NA1_9313")));
      await seedReceipt(prisma, {
        matchId: RiotMatchIdSchema.parse("NA1_9313"),
        kind,
      });
      expect(await unminted()).toBe(0);
    },
  );

  test.each([
    ["an ARCHIVE_ONLY match", { policy: "ARCHIVE_ONLY" }],
    ["a v1-owned match", { owner: "LEGACY_V1" }],
    ["a silent-backfill match", { deliveryMode: "silent-backfill" }],
    ["a match whose core is still running", { completedAt: null }],
    [
      "a match that finished inside the grace",
      { completedAt: new Date(NOW - 5 * MINUTE_MS) },
    ],
    [
      "a match observed before the window",
      {
        observedAt: new Date(NOW - 7 * HOUR_MS),
        completedAt: new Date(NOW - 6.5 * HOUR_MS),
      },
    ],
    ["a match nobody subscribes to", { subscription: null }],
    [
      "a match whose only subscription is muted",
      { subscription: { isMuted: true } },
    ],
    [
      "a match whose only subscription is queue-filtered",
      {
        subscription: {
          filters: JSON.stringify({
            filters: [{ type: "queue", queues: ["solo"] }],
          }),
        },
      },
    ],
    [
      "a match whose subscription was created after it finished",
      { subscription: { createdTime: new Date(NOW - 30 * MINUTE_MS) } },
    ],
  ] satisfies [string, Partial<OwedMatch>][])(
    "does not count %s",
    async (_label, overrides) => {
      await seedOwedMatch(
        prisma,
        owed(RiotMatchIdSchema.parse("NA1_9320"), overrides),
      );
      expect(await unminted()).toBe(0);
    },
  );
});

describe("oldestReadyNotificationIntentAt", () => {
  test("is null when nothing is ready", async () => {
    await seedIntent(prisma, {
      key: "postmatch:NA1_9401",
      matchId: RiotMatchIdSchema.parse("NA1_9401"),
      state: "pending",
      createdAt: new Date(NOW - 5 * HOUR_MS),
    });
    expect(await oldestReadyNotificationIntentAt(prisma)).toBeNull();
  });

  test("is the mint time of the longest-waiting ready intent", async () => {
    const oldest = new Date(NOW - 2 * HOUR_MS);
    await seedIntent(prisma, {
      key: "postmatch:NA1_9402",
      matchId: RiotMatchIdSchema.parse("NA1_9402"),
      state: "ready",
      createdAt: new Date(NOW - 10 * MINUTE_MS),
    });
    await seedIntent(prisma, {
      key: "postmatch:NA1_9403",
      matchId: RiotMatchIdSchema.parse("NA1_9403"),
      state: "ready",
      createdAt: oldest,
    });
    expect(await oldestReadyNotificationIntentAt(prisma)).toEqual(oldest);
  });

  test("ignores a ready intent a recovery batch is deliberately holding", async () => {
    // `no-external` holds everything; it is waiting on an operator by design.
    await seedRecoveryBatch(prisma, {
      id: "batch-held",
      policy: "no-external",
    });
    await seedIntent(prisma, {
      key: "postmatch:NA1_9404",
      matchId: RiotMatchIdSchema.parse("NA1_9404"),
      state: "ready",
      createdAt: new Date(NOW - 5 * HOUR_MS),
      recoveryBatchId: "batch-held",
    });
    // `normal` holds nothing, so its intent is stuck like any other.
    const released = new Date(NOW - HOUR_MS);
    await seedRecoveryBatch(prisma, { id: "batch-normal", policy: "normal" });
    await seedIntent(prisma, {
      key: "postmatch:NA1_9405",
      matchId: RiotMatchIdSchema.parse("NA1_9405"),
      state: "ready",
      createdAt: released,
      recoveryBatchId: "batch-normal",
    });
    expect(await oldestReadyNotificationIntentAt(prisma)).toEqual(released);
  });
});

describe("observationLag", () => {
  const since = new Date(NOW - 2 * HOUR_MS);

  test("reads zero, with zero observations, for an empty window", async () => {
    expect(await observationLag(prisma, { observedSince: since })).toEqual({
      observations: 0,
      p90Seconds: 0,
      maxSeconds: 0,
    });
  });

  test("reports the p90 and max of observation minus game start", async () => {
    // Ten live observations, lagged 10..100 minutes after game start.
    for (let index = 1; index <= 10; index += 1) {
      const observedAt = new Date(NOW - 30 * MINUTE_MS);
      await seedOwedMatch(prisma, {
        matchId: RiotMatchIdSchema.parse(
          `NA1_95${String(index).padStart(2, "0")}`,
        ),
        observedAt,
        completedAt: observedAt,
        gameCreatedAt: new Date(observedAt.getTime() - index * 10 * MINUTE_MS),
        subscription: null,
      });
    }
    const lag = await observationLag(prisma, { observedSince: since });
    expect(lag.observations).toBe(10);
    // percentile_cont interpolates: 0.9 of the way from 10 to 100 minutes.
    expect(lag.p90Seconds).toBeCloseTo(91 * 60, 3);
    expect(lag.maxSeconds).toBeCloseTo(100 * 60, 3);
  });

  const recent = new Date(NOW - 30 * MINUTE_MS);
  test.each<[string, Partial<OwedMatch>]>([
    [
      "a silent backfill, which is late on purpose",
      { deliveryMode: "silent-backfill" },
    ],
    [
      "an ARCHIVE_ONLY match, which is never reported",
      { policy: "ARCHIVE_ONLY" },
    ],
    [
      "an observation before the window",
      { observedAt: new Date(NOW - 3 * HOUR_MS) },
    ],
    [
      "a newly onboarded account's pre-registration seed match",
      { accountCreatedTime: new Date(recent.getTime() - MINUTE_MS) },
    ],
  ])("leaves out %s", async (_label, overrides) => {
    const observedAt = overrides.observedAt ?? recent;
    await seedOwedMatch(prisma, {
      matchId: RiotMatchIdSchema.parse("NA1_9601"),
      completedAt: observedAt,
      gameCreatedAt: new Date(observedAt.getTime() - 10 * HOUR_MS),
      subscription: null,
      ...overrides,
      observedAt,
    });
    const lag = await observationLag(prisma, { observedSince: since });
    expect(lag.observations).toBe(0);
  });

  test("keeps real outage lag for already-tracked accounts, including shared matches with a newly added account", async () => {
    const observedAt = new Date(NOW - 20 * MINUTE_MS);
    const sixHoursBefore = new Date(observedAt.getTime() - 6 * HOUR_MS);
    const twentyNineDaysBefore = new Date(
      observedAt.getTime() - 29 * 24 * HOUR_MS,
    );

    // 1. Two newly added accounts played in the same 29-day-old game before
    // either was tracked: excluded.
    const onboardingMatch = RiotMatchIdSchema.parse("NA1_9701");
    await seedOwedMatch(prisma, {
      matchId: onboardingMatch,
      observedAt,
      completedAt: observedAt,
      gameCreatedAt: twentyNineDaysBefore,
      accountCreatedTime: new Date(observedAt.getTime() - MINUTE_MS),
      subscription: null,
    });
    const secondNewPuuid = testPuuid("NA1_9701-second");
    const baseAccount = await prisma.account.findFirstOrThrow({
      where: { puuid: testPuuid(onboardingMatch) },
    });
    await prisma.account.create({
      data: {
        alias: "second-new-account",
        puuid: secondNewPuuid,
        region: baseAccount.region,
        playerId: baseAccount.playerId,
        serverId: baseAccount.serverId,
        creatorDiscordId: baseAccount.creatorDiscordId,
        createdTime: new Date(observedAt.getTime() - 30_000),
        updatedTime: new Date(observedAt.getTime() - 30_000),
      },
    });
    await prisma.matchTrackedAccount.create({
      data: {
        riotMatchId: onboardingMatch,
        puuid: secondNewPuuid,
        cursorAdvancedAt: observedAt,
      },
    });
    expect(await observationLag(prisma, { observedSince: since })).toEqual({
      observations: 0,
      p90Seconds: 0,
      maxSeconds: 0,
    });

    // 2. An already-tracked account suffers a 6-hour discovery stall, and the
    // same match also contains a newly onboarded participant: still counted.
    const outageMatch = RiotMatchIdSchema.parse("NA1_9702");
    await seedOwedMatch(prisma, {
      matchId: outageMatch,
      observedAt,
      completedAt: observedAt,
      gameCreatedAt: sixHoursBefore,
      accountCreatedTime: new Date(observedAt.getTime() - MINUTE_MS),
      subscription: null,
    });
    const establishedPuuid = testPuuid("NA1_9702-established");
    await prisma.account.create({
      data: {
        alias: "established-account",
        puuid: establishedPuuid,
        region: baseAccount.region,
        playerId: baseAccount.playerId,
        serverId: baseAccount.serverId,
        creatorDiscordId: baseAccount.creatorDiscordId,
        createdTime: new Date(sixHoursBefore.getTime() - 24 * HOUR_MS),
        updatedTime: new Date(sixHoursBefore.getTime() - 24 * HOUR_MS),
      },
    });
    await prisma.matchTrackedAccount.create({
      data: {
        riotMatchId: outageMatch,
        puuid: establishedPuuid,
        cursorAdvancedAt: observedAt,
      },
    });

    const lag = await observationLag(prisma, { observedSince: since });
    expect(lag.observations).toBe(1);
    expect(lag.p90Seconds).toBeCloseTo(6 * 3600, 3);
    expect(lag.maxSeconds).toBeCloseTo(6 * 3600, 3);
  });
});
