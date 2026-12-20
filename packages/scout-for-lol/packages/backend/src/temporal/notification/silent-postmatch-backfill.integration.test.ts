import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { RawMatchSchema } from "@scout-for-lol/data";
import {
  IsoInstantSchema,
  NotificationIntentKeySchema,
  RiotMatchIdSchema,
  type RiotMatchId,
} from "@scout-for-lol/domain/identity/brands.ts";
import { LeaguePuuidSchema } from "@scout-for-lol/domain/identity/league-account.ts";
import { NotificationIntentSchema } from "@scout-for-lol/domain/notifications/intent.ts";
import type { PipelineOwner } from "@scout-for-lol/domain/match-processing/states.ts";
import {
  SCOUT_MATCH_PHASES,
  SCOUT_MATCH_RECEIPT_KINDS,
  scoutMatchStageEvidenceCodec,
} from "@scout-for-lol/temporal/match-receipts";
import {
  createTestDatabase,
  testDatabaseModule,
} from "#src/testing/test-database.ts";
import { testChannelId, testGuildId } from "#src/testing/test-ids.ts";

/**
 * The silent post-match backfill writes one suppression receipt without
 * changing rank history, storing an image, creating an intent or contacting
 * Discord. Each refusal leaves the receipts and intents untouched.
 */
const { prisma } = createTestDatabase("scout-v2-silent-postmatch-backfill");

const RIFT = RawMatchSchema.parse(
  await Bun.file(
    new URL("../../../../../testdata/rift.json", import.meta.url),
  ).json(),
);
const PUUID = LeaguePuuidSchema.parse(RIFT.info.participants[0]?.puuid);
const GAME_CREATION = Date.parse("2026-09-23T04:00:00.000Z");

const world = vi.hoisted(() => ({
  deliverable: 1,
  unexpectedCalls: new Array<string>(),
}));

vi.mock("#src/database/index.ts", async () => await testDatabaseModule(prisma));

function forbidden(name: string): () => never {
  return () => {
    world.unexpectedCalls.push(name);
    throw new Error(`The silent backfill called ${name}`);
  };
}
vi.mock("#src/league/discord/channel.ts", () => ({
  send: forbidden("league/discord/channel.send"),
  ChannelSendError: class extends Error {},
  isReplyPermissionError: () => false,
}));
vi.mock("#src/discord/utils/dm.ts", () => ({
  sendDM: forbidden("discord/utils/dm.sendDM"),
}));
vi.mock("#src/discord/utils/channel.ts", () => ({
  fetchChannelForDelivery: forbidden("discord/utils/channel.fetch"),
  asTextChannel: forbidden("discord/utils/channel.asTextChannel"),
}));

vi.mock("#src/temporal/match/match-context.ts", () => ({
  resolveScoutObservedMatchContext: (riotMatchId: RiotMatchId) =>
    Promise.resolve({
      matchId: riotMatchId,
      riotMatchId,
      matchData: {
        ...RIFT,
        metadata: { ...RIFT.metadata, matchId: riotMatchId },
        info: { ...RIFT.info, gameCreation: GAME_CREATION },
      },
      matchDataSource: "RIOT",
      observedPuuids: [PUUID],
    }),
}));
vi.mock("#src/temporal/notification-lane/notification-render.ts", () => ({
  renderNotificationArtifact: forbidden("renderNotificationArtifact"),
}));
vi.mock("#src/league/tasks/notification-filters.ts", () => ({
  resolvePostmatchDeliveryChannels: () =>
    Promise.resolve({
      subscribed: [],
      // A real subscribed channel, so a minter handed this audience WOULD
      // mint — which is what lets the mutation proof in the header fail on
      // the intent count rather than on a malformed stub.
      deliverable: Array.from({ length: world.deliverable }, () => ({
        channel: testChannelId("9709"),
        serverId: testGuildId("5"),
        subscriptions: [],
      })),
      guildIds: [testGuildId("5")],
    }),
}));
vi.mock("#src/storage/s3-helpers.ts", () => ({
  saveToS3: forbidden("saveToS3"),
}));

const { backfillSilentPostmatchArtifact } =
  await import("#src/temporal/notification/silent-postmatch-backfill.ts");
const { observeMatch } =
  await import("#src/database/durable/observation-repository.ts");
const { recordReceipt } =
  await import("#src/database/durable/receipt-repository.ts");
const { upsertIntent } =
  await import("#src/database/durable/intent-repository.ts");
const { recordTrackedAccounts } =
  await import("#src/database/durable/tracked-account-repository.ts");
const { buildReceipt } = await import("#src/report-lake/durable-receipts.ts");
const {
  SCOUT_SILENT_POSTMATCH_RECEIPT_KIND,
  scoutNotificationRenderEvidenceCodec,
  scoutNotificationRenderReceiptKind,
} = await import("#src/temporal/notification-lane/notification-receipts.ts");

afterAll(async () => {
  await prisma.$disconnect();
});

const STAGE = "dev" as const;
let matchSequence = 9700;

type Seed = {
  owner?: PipelineOwner;
  deliveryMode?: "live" | "silent-backfill";
  phases?: readonly (typeof SCOUT_MATCH_PHASES)[number][];
  cursorAdvanced?: boolean;
};

/** A match exactly as the mint-less core left it, unless told otherwise. */
async function seedMatch(seed: Seed = {}): Promise<RiotMatchId> {
  matchSequence += 1;
  const matchId = RiotMatchIdSchema.parse(`NA1_${matchSequence.toString()}`);
  await observeMatch(prisma, {
    matchId,
    platformRoute: "NA1",
    policy: "FULL",
    deliveryMode: seed.deliveryMode ?? "live",
    matchDataSource: "RIOT",
    owner: seed.owner ?? { kind: "temporal-v2" },
    promotion: null,
    gameCreatedAt: IsoInstantSchema.parse(
      new Date(GAME_CREATION).toISOString(),
    ),
    observedAt: IsoInstantSchema.parse("2026-09-23T04:40:00.000Z"),
    artifacts: { match: null, timeline: null },
  });
  for (const phase of seed.phases ?? SCOUT_MATCH_PHASES) {
    await recordReceipt(
      prisma,
      buildReceipt({
        matchId,
        kind: SCOUT_MATCH_RECEIPT_KINDS[phase],
        recordedAt: new Date("2026-09-23T04:41:00.000Z"),
        evidence: scoutMatchStageEvidenceCodec.serialize({
          riotMatchId: matchId,
          phase,
        }),
      }),
    );
  }
  await recordTrackedAccounts(prisma, [
    {
      matchId,
      puuid: PUUID,
      playerId: null,
      accountId: null,
      cursorAdvancedAt:
        (seed.cursorAdvanced ?? true)
          ? IsoInstantSchema.parse("2026-09-23T04:42:00.000Z")
          : null,
    },
  ]);
  return matchId;
}

const RANK = {
  division: 2,
  tier: "gold",
  lp: 40,
  wins: 10,
  losses: 8,
};

async function seedCapturedRank(matchId: RiotMatchId): Promise<string> {
  const row = await prisma.matchRankHistory.create({
    data: {
      matchId,
      puuid: PUUID,
      queueType: "flex",
      rankBefore: JSON.stringify({ ...RANK, lp: 20 }),
      rankAfter: JSON.stringify(RANK),
      matchGameCreationAt: new Date(GAME_CREATION),
      matchGameEndAt: new Date(GAME_CREATION + 30 * 60_000),
      capturedAt: new Date("2026-09-23T04:41:00.000Z"),
    },
  });
  return JSON.stringify(row);
}

async function durableSideEffects(matchId: RiotMatchId) {
  return {
    intents: await prisma.matchNotificationIntent.count({
      where: { riotMatchId: matchId },
    }),
    renderReceipts: await prisma.matchProcessingReceipt.count({
      where: { riotMatchId: matchId, kind: "v2-notification-render-postmatch" },
    }),
    suppressions: await prisma.matchProcessingReceipt.count({
      where: {
        riotMatchId: matchId,
        kind: SCOUT_SILENT_POSTMATCH_RECEIPT_KIND,
      },
    }),
  };
}

beforeEach(() => {
  world.deliverable = 1;
  world.unexpectedCalls.length = 0;
});

describe("a match the mint-less core finished", () => {
  test("records one suppression without rendering, minting an intent or reaching Discord", async () => {
    const matchId = await seedMatch();
    const captured = await seedCapturedRank(matchId);

    expect(
      await backfillSilentPostmatchArtifact({
        stage: STAGE,
        riotMatchId: matchId,
      }),
    ).toEqual({ outcome: "rendered" });

    expect(await durableSideEffects(matchId)).toEqual({
      intents: 0,
      renderReceipts: 0,
      suppressions: 1,
    });
    expect(world.unexpectedCalls).toEqual([]);

    const standing = await prisma.matchRankHistory.findFirstOrThrow({
      where: { matchId },
    });
    expect(JSON.stringify(standing)).toBe(captured);
  });

  test("a rerun leaves the original suppression receipt in place", async () => {
    const matchId = await seedMatch();
    await backfillSilentPostmatchArtifact({
      stage: STAGE,
      riotMatchId: matchId,
    });
    const receiptsAfterFirst = await prisma.matchProcessingReceipt.findMany({
      where: { riotMatchId: matchId },
      orderBy: { id: "asc" },
    });

    expect(
      await backfillSilentPostmatchArtifact({
        stage: STAGE,
        riotMatchId: matchId,
      }),
    ).toEqual({ outcome: "skipped", reason: "already-rendered" });

    expect(world.unexpectedCalls).toEqual([]);
    expect(
      await prisma.matchProcessingReceipt.findMany({
        where: { riotMatchId: matchId },
        orderBy: { id: "asc" },
      }),
    ).toEqual(receiptsAfterFirst);
  });

  test("an existing legacy render receipt keeps a historical repair settled", async () => {
    const matchId = await seedMatch();
    await recordReceipt(
      prisma,
      buildReceipt({
        matchId,
        kind: scoutNotificationRenderReceiptKind("postmatch"),
        recordedAt: new Date(GAME_CREATION),
        evidence: scoutNotificationRenderEvidenceCodec.serialize({
          artifact: "unsupported-queue",
          riotMatchId: matchId,
          queueId: 9999,
          gameMode: "UNKNOWN",
          gameType: null,
          players: ["Tracked player"],
        }),
      }),
    );

    await expect(
      backfillSilentPostmatchArtifact({ stage: STAGE, riotMatchId: matchId }),
    ).resolves.toEqual({ outcome: "skipped", reason: "already-rendered" });
    expect(await durableSideEffects(matchId)).toEqual({
      intents: 0,
      renderReceipts: 1,
      suppressions: 0,
    });
    expect(world.unexpectedCalls).toEqual([]);
  });
});

describe("what the backfill refuses, before any effect", () => {
  test.each([
    {
      name: "a match v1 owns",
      seed: { owner: { kind: "legacy-v1" } },
      reason: "not-v2-owned",
    },
    {
      name: "a silent-backfill observation",
      seed: { deliveryMode: "silent-backfill" },
      reason: "observed-silent",
    },
    {
      name: "a core that has not attested every phase",
      seed: { phases: ["archive", "observation"] },
      reason: "core-incomplete",
    },
    {
      name: "a core whose cursor has not advanced",
      seed: { cursorAdvanced: false },
      reason: "core-incomplete",
    },
  ] satisfies readonly { name: string; seed: Seed; reason: string }[])(
    "$name",
    async (scenario) => {
      const matchId = await seedMatch(scenario.seed);

      expect(
        await backfillSilentPostmatchArtifact({
          stage: STAGE,
          riotMatchId: matchId,
        }),
      ).toEqual({ outcome: "skipped", reason: scenario.reason });
      expect(world.unexpectedCalls).toEqual([]);
      expect(await durableSideEffects(matchId)).toEqual({
        intents: 0,
        renderReceipts: 0,
        suppressions: 0,
      });
    },
  );

  test("a match whose postmatch intent stands is the live lane's", async () => {
    const matchId = await seedMatch();
    await upsertIntent(prisma, {
      matchId,
      intent: NotificationIntentSchema.parse({
        key: NotificationIntentKeySchema.parse(
          `postmatch-discord:${matchId}:9701`,
        ),
        kind: "postmatch",
        origin: { kind: "live" },
        target: { kind: "channel", channelId: testChannelId("9701") },
        freshnessDeadline: "2099-01-01T00:00:00.000Z",
        createdAt: "2026-09-23T04:43:00.000Z",
        attemptCount: 0,
        state: { kind: "pending" },
      }),
    });

    expect(
      await backfillSilentPostmatchArtifact({
        stage: STAGE,
        riotMatchId: matchId,
      }),
    ).toEqual({ outcome: "skipped", reason: "postmatch-intent-standing" });
    expect(world.unexpectedCalls).toEqual([]);
  });

  test("a match with no deliverable channel needs no suppression", async () => {
    const matchId = await seedMatch();
    world.deliverable = 0;

    expect(
      await backfillSilentPostmatchArtifact({
        stage: STAGE,
        riotMatchId: matchId,
      }),
    ).toEqual({ outcome: "skipped", reason: "no-deliverable-channel" });
    expect(world.unexpectedCalls).toEqual([]);
    const effects = await durableSideEffects(matchId);
    expect(effects.suppressions).toBe(0);
  });

  test("a match the pipeline never observed fails non-retryably", async () => {
    await expect(
      backfillSilentPostmatchArtifact({
        stage: STAGE,
        riotMatchId: RiotMatchIdSchema.parse("NA1_1"),
      }),
    ).rejects.toMatchObject({
      type: "MissingDomainRecord",
      nonRetryable: true,
    });
  });
});
