import type {
  DiscordChannelId,
  DiscordGuildId,
} from "@scout-for-lol/domain/identity/discord.ts";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";

import { dareStatusAnnouncementCodec } from "#src/dares/presentation/notify/dare-status-message.ts";
import {
  upsertIntent,
  upsertSubjectIntent,
} from "#src/database/durable/intent-repository.ts";
import { listReceipts } from "#src/database/durable/receipt-repository.ts";
import type * as ReportGeneratorModule from "#src/league/tasks/postmatch/match-report-generator.ts";
import { duelStatusAnnouncementCodec } from "#src/progression/duels/status-message.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import { testChannelId } from "#src/testing/test-ids.ts";
import {
  DiscordGuildIdSchema,
  PlayerConfigEntrySchema,
  getExampleMatch,
} from "@scout-for-lol/data";
import { createGuildTrackedRoster } from "#src/database/tenancy/scope.ts";
import type { PrematchPresentation } from "#src/temporal/notification-lane/notification-preparation.ts";
import {
  NotificationIntentKeySchema,
  RiotMatchIdSchema,
  type NotificationIntentKey,
  type RiotMatchId,
} from "@scout-for-lol/domain/identity/brands.ts";
import {
  NotificationIntentSchema,
  type NotificationIntentKind,
} from "@scout-for-lol/domain/notifications/intent.ts";

/**
 * The preparation Activity against real receipts and locks. Each notification
 * kind and guild presentation gets its own input, and concurrent callers for
 * the same input reuse one preparation.
 */
const testDatabase = createTestDatabase("temporal-v2-notification-render");
Bun.env["DATABASE_URL"] = testDatabase.dbUrl;
const { prisma } = testDatabase;
vi.mock("#src/discord/utils/channel.ts", () => ({
  fetchChannelForDelivery: (channelId: DiscordChannelId) =>
    Promise.resolve(
      world.guilds.has(channelId)
        ? { guildId: world.guilds.get(channelId) }
        : null,
    ),
}));
vi.mock("#src/league/clash/access.ts", () => ({
  clashSurfaceEnabledForGuild: (guildId: DiscordGuildId) =>
    Promise.resolve(world.clashGuilds.has(guildId)),
}));

const world = vi.hoisted(() => ({
  put: vi.fn(() => {
    throw new Error("Preparing a notification tried to upload an image");
  }),
  renders: 0,
  guilds: new Map<string, string>(),
  clashGuilds: new Set<string>(),
  renderedClash: new Array<boolean | undefined>(),
  renderDelayMs: 0,
  /** When set, the observed match is in this queue instead of solo. */
  unsupportedQueue: false,
}));

vi.mock("#src/temporal/match/match-context.ts", () => ({
  resolveGuildObservedMatchContext: (
    riotMatchId: RiotMatchId,
    guildId: DiscordGuildId,
  ) =>
    Promise.resolve({
      matchId: riotMatchId,
      riotMatchId,
      matchData: {
        metadata: { matchId: riotMatchId },
        info: world.unsupportedQueue
          ? { queueId: 9999, gameMode: "NEWMODE", gameType: "MATCHED_GAME" }
          : { queueId: 420, gameMode: "CLASSIC", gameType: "MATCHED_GAME" },
      },
      roster: createGuildTrackedRoster(
        guildId,
        world.unsupportedQueue
          ? [
              PlayerConfigEntrySchema.parse({
                alias: "jerred",
                league: {
                  leagueAccount: {
                    puuid: "p".repeat(78),
                    region: "AMERICA_NORTH",
                  },
                },
              }),
            ]
          : [],
      ),
    }),
}));
vi.mock(
  "#src/league/tasks/postmatch/match-report-generator.ts",
  async (importOriginal) => ({
    ...(await importOriginal<typeof ReportGeneratorModule>()),
    prepareMatchReport: async () => {
      world.renders += 1;
      await new Promise((done) => setTimeout(done, world.renderDelayMs));
      return {
        model: getExampleMatch("ranked"),
        content: "someone finished a game",
        components: "none",
      };
    },
  }),
);
vi.mock("#src/temporal/notification/prematch-notification.ts", () => ({
  preparePrematchNotification: (
    _matchId: string,
    presentation: PrematchPresentation,
  ) => {
    world.renders += 1;
    world.renderedClash.push(presentation.clashEnabled);
    return Promise.resolve({
      kind: "text",
      embed: {
        title: "A game started",
        description: "Scout found a match",
        color: 0,
        timestamp: "2026-09-18T00:00:00.000Z",
        fields: [],
      },
    });
  },
}));
vi.mock("#src/storage/s3-helpers.ts", () => ({
  saveToS3: world.put,
}));

const { prisma: activityPrisma } = await import("#src/database/index.ts");
const { renderNotificationArtifact } =
  await import("#src/temporal/notification-lane/notification-render.ts");
const { readPostmatchPreparation } =
  await import("#src/temporal/notification-lane/notification-preparation.ts");

afterAll(async () => {
  await prisma.$disconnect();
  await activityPrisma.$disconnect();
});

const STAGE = "dev" as const;
const DEFAULT_GUILD = DiscordGuildIdSchema.parse("100000000000009400");
let matchSequence = 9400;

async function seedIntent(
  matchId: RiotMatchId,
  kind: NotificationIntentKind,
  channel: string,
): Promise<NotificationIntentKey> {
  const key = NotificationIntentKeySchema.parse(
    `${kind}-discord:${matchId}:${channel}`,
  );
  expect(
    await upsertIntent(prisma, {
      matchId: matchId,
      intent: NotificationIntentSchema.parse({
        key,
        kind,
        origin: { kind: "live" },
        target: { kind: "channel", channelId: testChannelId(channel) },
        freshnessDeadline: "2099-01-01T00:00:00.000Z",
        createdAt: "2026-09-18T00:00:00.000Z",
        attemptCount: 0,
        state: { kind: "ready" },
      }),
    }),
  ).toEqual({ outcome: "applied" });
  return key;
}

function nextMatch(): string {
  matchSequence += 1;
  return `NA1_${matchSequence.toString()}`;
}

beforeEach(async () => {
  await prisma.matchProcessingReceipt.deleteMany();
  await prisma.notificationPresentation.deleteMany();
  world.put.mockClear();
  world.renders = 0;
  world.renderDelayMs = 0;
  world.unsupportedQueue = false;
  world.guilds.clear();
  world.clashGuilds.clear();
  world.renderedClash.length = 0;
});

async function expectStatusWithoutMatchRender(
  intentKey: NotificationIntentKey,
): Promise<void> {
  expect(await renderNotificationArtifact({ stage: STAGE, intentKey })).toEqual(
    { outcome: "rendered" },
  );
  expect(world.renders).toBe(0);
  expect(world.put).not.toHaveBeenCalled();
  expect(await prisma.matchProcessingReceipt.count()).toBe(0);
}

describe("guild-scoped postmatch preparation", () => {
  test("mixed guilds prepare separate guild-scoped postmatch receipts while sibling channels reuse one", async () => {
    const matchId = RiotMatchIdSchema.parse(nextMatch());
    const guildAFirst = await seedIntent(matchId, "postmatch", "9461");
    const guildASecond = await seedIntent(matchId, "postmatch", "9462");
    const guildB = await seedIntent(matchId, "postmatch", "9463");
    const firstGuild = DiscordGuildIdSchema.parse("100000000000009461");
    const secondGuild = DiscordGuildIdSchema.parse("100000000000009462");
    world.guilds.set(testChannelId("9461"), firstGuild);
    world.guilds.set(testChannelId("9462"), firstGuild);
    world.guilds.set(testChannelId("9463"), secondGuild);

    expect(
      await renderNotificationArtifact({
        stage: STAGE,
        intentKey: guildAFirst,
      }),
    ).toEqual({ outcome: "rendered" });
    expect(
      await renderNotificationArtifact({
        stage: STAGE,
        intentKey: guildASecond,
      }),
    ).toEqual({ outcome: "reused" });
    expect(
      await renderNotificationArtifact({ stage: STAGE, intentKey: guildB }),
    ).toEqual({ outcome: "rendered" });
    expect(world.renders).toBe(2);
    const receipts = await listReceipts(prisma, { matchId });
    expect(receipts.map((receipt) => receipt.receipt.scope)).toEqual(
      expect.arrayContaining([
        { kind: "guild", guildId: firstGuild },
        { kind: "guild", guildId: secondGuild },
      ]),
    );
    expect(await readPostmatchPreparation(matchId, firstGuild)).not.toBeNull();
    expect(await readPostmatchPreparation(matchId, secondGuild)).not.toBeNull();
  });

  test("an unresolved channel never writes a global receipt", async () => {
    const matchId = RiotMatchIdSchema.parse(nextMatch());
    const intent = await seedIntent(matchId, "postmatch", "9499");
    expect(
      await renderNotificationArtifact({ stage: STAGE, intentKey: intent }),
    ).toEqual({ outcome: "reused" });
    expect(world.renders).toBe(0);
    expect(await listReceipts(prisma, { matchId })).toEqual([]);
  });
});

describe("render receipts are keyed by kind", () => {
  test("mixed guilds receive separately attested Clash and ordinary screens with frozen decisions", async () => {
    const matchId = nextMatch();
    const first = await seedIntent(
      RiotMatchIdSchema.parse(matchId),
      "prematch",
      "9451",
    );
    const second = await seedIntent(
      RiotMatchIdSchema.parse(matchId),
      "prematch",
      "9452",
    );
    const firstGuild = DiscordGuildIdSchema.parse("100000000000009451");
    const secondGuild = DiscordGuildIdSchema.parse("100000000000009452");
    world.guilds.set(testChannelId("9451"), firstGuild);
    world.guilds.set(testChannelId("9452"), secondGuild);
    world.clashGuilds.add(firstGuild);
    await renderNotificationArtifact({ stage: STAGE, intentKey: first });
    await renderNotificationArtifact({ stage: STAGE, intentKey: second });
    expect(world.renderedClash).toEqual([true, false]);
    expect(world.put).not.toHaveBeenCalled();
    const receipts = await listReceipts(prisma, {
      matchId: RiotMatchIdSchema.parse(matchId),
    });
    expect(receipts.map((receipt) => receipt.receipt.scope)).toEqual(
      expect.arrayContaining([
        { kind: "guild", guildId: firstGuild },
        { kind: "guild", guildId: secondGuild },
      ]),
    );
    world.clashGuilds.clear();
    expect(
      await renderNotificationArtifact({ stage: STAGE, intentKey: first }),
    ).toEqual({ outcome: "reused" });
    expect(world.renderedClash).toEqual([true, false]);
  });
  test("a Dare status has no match render receipt or object", async () => {
    const intentKey = NotificationIntentKeySchema.parse(
      "dare-status:test:recipient:200000000000000902",
    );
    expect(
      await upsertSubjectIntent(prisma, {
        dareId: 902,
        intent: NotificationIntentSchema.parse({
          key: intentKey,
          kind: "dare-status",
          origin: { kind: "live" },
          target: { kind: "dm", accountId: "200000000000000902" },
          freshnessDeadline: "2099-01-01T00:00:00.000Z",
          createdAt: "2026-09-30T00:00:00.000Z",
          attemptCount: 0,
          announcement: dareStatusAnnouncementCodec.serialize({
            dareId: 902,
            revision: 1,
            guildId: DiscordGuildIdSchema.parse("100000000000000902"),
            category: "progress",
            kind: "advanced",
            summary: "One win remains.",
          }),
          state: { kind: "pending" },
        }),
      }),
    ).toEqual({ outcome: "applied" });
    await expectStatusWithoutMatchRender(intentKey);
  });

  test("a Duel status has no match render receipt or object", async () => {
    const duelId = crypto.randomUUID();
    const intentKey = NotificationIntentKeySchema.parse(
      `duel-status:duel-invited:${duelId}`,
    );
    expect(
      await upsertSubjectIntent(prisma, {
        duelId,
        intent: NotificationIntentSchema.parse({
          key: intentKey,
          kind: "duel-status",
          origin: { kind: "live" },
          target: { kind: "channel", channelId: testChannelId("901") },
          freshnessDeadline: "2099-01-01T00:00:00.000Z",
          createdAt: "2026-09-18T00:00:00.000Z",
          attemptCount: 0,
          announcement: duelStatusAnnouncementCodec.serialize({
            guildId: DiscordGuildIdSchema.parse("100000000000000901"),
            payload: {
              kind: "invited",
              seriesId: duelId,
              mentionDiscordIds: [],
            },
          }),
          state: { kind: "pending" },
        }),
      }),
    ).toEqual({ outcome: "applied" });
    await expectStatusWithoutMatchRender(intentKey);
  });
  test("a standing prematch receipt does not satisfy a postmatch render", async () => {
    const matchId = nextMatch();
    world.guilds.set(testChannelId("9401"), DEFAULT_GUILD);
    world.guilds.set(testChannelId("9402"), DEFAULT_GUILD);
    const prematch = await seedIntent(
      RiotMatchIdSchema.parse(matchId),
      "prematch",
      "9401",
    );
    const postmatch = await seedIntent(
      RiotMatchIdSchema.parse(matchId),
      "postmatch",
      "9402",
    );

    expect(
      await renderNotificationArtifact({ stage: STAGE, intentKey: prematch }),
    ).toEqual({ outcome: "rendered" });
    expect(
      await readPostmatchPreparation(
        RiotMatchIdSchema.parse(matchId),
        DEFAULT_GUILD,
      ),
    ).toBeNull();

    expect(
      await renderNotificationArtifact({
        stage: STAGE,
        intentKey: postmatch,
      }),
    ).toEqual({ outcome: "rendered" });

    expect(world.renders).toBe(2);
    const receipts = await listReceipts(prisma, {
      matchId: RiotMatchIdSchema.parse(matchId),
    });
    expect(receipts.map((record) => record.receipt.kind).sort()).toEqual([
      "v2-notification-prepare-postmatch",
      "v2-notification-prepare-prematch-guild-ordinary",
    ]);
  });

  test("a standing postmatch receipt does not satisfy a prematch render", async () => {
    const matchId = nextMatch();
    world.guilds.set(testChannelId("9403"), DEFAULT_GUILD);
    world.guilds.set(testChannelId("9404"), DEFAULT_GUILD);
    const postmatch = await seedIntent(
      RiotMatchIdSchema.parse(matchId),
      "postmatch",
      "9403",
    );
    const prematch = await seedIntent(
      RiotMatchIdSchema.parse(matchId),
      "prematch",
      "9404",
    );

    await renderNotificationArtifact({ stage: STAGE, intentKey: postmatch });
    expect(
      await renderNotificationArtifact({ stage: STAGE, intentKey: prematch }),
    ).toEqual({ outcome: "rendered" });
    expect(world.renders).toBe(2);
  });

  test("an unsupported queue attests the typed notice and renders no image", async () => {
    world.unsupportedQueue = true;
    const matchId = RiotMatchIdSchema.parse(nextMatch());
    world.guilds.set(testChannelId("9407"), DEFAULT_GUILD);
    const intent = await seedIntent(matchId, "postmatch", "9407");

    expect(
      await renderNotificationArtifact({ stage: STAGE, intentKey: intent }),
    ).toEqual({ outcome: "rendered" });

    expect(world.renders).toBe(0);
    expect(world.put).not.toHaveBeenCalled();
    expect(await readPostmatchPreparation(matchId, DEFAULT_GUILD)).toEqual({
      artifact: "unsupported-queue",
      riotMatchId: matchId,
      queueId: 9999,
      gameMode: "NEWMODE",
      gameType: "MATCHED_GAME",
      players: ["jerred"],
    });
  });

  test("a second child of the same kind reuses the standing artifact", async () => {
    const matchId = nextMatch();
    world.guilds.set(testChannelId("9405"), DEFAULT_GUILD);
    world.guilds.set(testChannelId("9406"), DEFAULT_GUILD);
    const first = await seedIntent(
      RiotMatchIdSchema.parse(matchId),
      "postmatch",
      "9405",
    );
    const second = await seedIntent(
      RiotMatchIdSchema.parse(matchId),
      "postmatch",
      "9406",
    );

    await renderNotificationArtifact({ stage: STAGE, intentKey: first });
    expect(
      await renderNotificationArtifact({ stage: STAGE, intentKey: second }),
    ).toEqual({ outcome: "reused" });
    expect(world.renders).toBe(1);
  });
});

describe("concurrent preparation for one match and kind", () => {
  test("freezes one JSON model without uploading an image", async () => {
    const matchId = nextMatch();
    world.guilds.set(testChannelId("9407"), DEFAULT_GUILD);
    world.guilds.set(testChannelId("9408"), DEFAULT_GUILD);
    const a = await seedIntent(
      RiotMatchIdSchema.parse(matchId),
      "postmatch",
      "9407",
    );
    const b = await seedIntent(
      RiotMatchIdSchema.parse(matchId),
      "postmatch",
      "9408",
    );
    world.renderDelayMs = 300;

    const [first, second] = await Promise.all([
      renderNotificationArtifact({ stage: STAGE, intentKey: a }),
      renderNotificationArtifact({ stage: STAGE, intentKey: b }),
    ]);

    expect(world.put).not.toHaveBeenCalled();
    expect(world.renders).toBe(1);
    expect([first, second].map((result) => result.outcome).sort()).toEqual([
      "rendered",
      "reused",
    ]);
    expect(
      await readPostmatchPreparation(
        RiotMatchIdSchema.parse(matchId),
        DEFAULT_GUILD,
      ),
    ).toMatchObject({
      artifact: "postmatch",
      model: { queueType: "solo" },
      content: "someone finished a game",
    });
    const receipts = await listReceipts(prisma, {
      matchId: RiotMatchIdSchema.parse(matchId),
    });
    expect(receipts).toHaveLength(1);
  }, 30_000);
});
