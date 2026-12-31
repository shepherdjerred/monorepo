import { afterAll, beforeEach, expect, test, vi } from "vitest";
import {
  DiscordAccountIdSchema,
  DiscordGuildIdSchema,
  LeaguePuuidSchema,
  RankSchema,
  RawCurrentGameInfoSchema,
  RawMatchSchema,
  type DiscordChannelId,
  type DiscordGuildId,
  type LeaguePuuid,
  type Rank,
  type RawCurrentGameInfo,
  type RawMatch,
} from "@scout-for-lol/data";
import {
  IsoInstantSchema,
  NotificationIntentKeySchema,
  RiotMatchIdSchema,
  S3ObjectKeySchema,
  Sha256DigestSchema,
  type NotificationIntentKey,
  type RiotMatchId,
} from "@scout-for-lol/domain/identity/brands.ts";
import {
  NotificationAttemptNonceSchema,
  NotificationIntentSchema,
  type NotificationIntentKind,
} from "@scout-for-lol/domain/notifications/intent.ts";
import { upsertIntent } from "#src/database/durable/intent-repository.ts";
import { observeMatch } from "#src/database/durable/observation-repository.ts";
import {
  listReceipts,
  recordReceipt,
} from "#src/database/durable/receipt-repository.ts";
import { recordTrackedAccounts } from "#src/database/durable/tracked-account-repository.ts";
import { platformRouteOf } from "#src/durable/match/match-identity.ts";
import classicEndOfGameFixture from "#src/scout-client/canonical/testdata/classic-end-of-game.json";
import type * as LoadingScreenBuilderModule from "#src/league/tasks/prematch/loading-screen-builder.ts";
import type * as ReportImageModule from "#src/league/tasks/postmatch/match-report-image.ts";
import {
  createTestDatabase,
  testDatabaseModule,
} from "#src/testing/test-database.ts";
import { holdTestClock } from "#src/testing/riot/test-clock.ts";
import { testChannelId } from "#src/testing/test-ids.ts";

/**
 * Regression suite for cross-server alias and player leakage in match
 * notifications (GitHub #6777).
 *
 * Verifies against real PostgreSQL rows (Player, Account, Subscription,
 * MatchObservation, MatchTrackedAccount, MatchRankHistory, MatchReportSnapshot,
 * MatchProcessingReceipt, NotificationPresentation, MatchNotificationIntent)
 * that each Discord server only receives its own tracked players and aliases
 * across postmatch reports, unsupported-queue notices, frozen scoreboards, and
 * prematch announcements.
 */
const { prisma } = createTestDatabase(
  "temporal-v2-notification-guild-isolation",
);
vi.mock("#src/database/index.ts", async () => await testDatabaseModule(prisma));

const RIFT_PATH = `${import.meta.dir}/../../../../../testdata/rift.json`;
const IMAGE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1]);

const GUILD_A = DiscordGuildIdSchema.parse("100000000000006777");
const GUILD_B = DiscordGuildIdSchema.parse("200000000000006777");
const CREATOR_A = DiscordAccountIdSchema.parse("300000000000006777");
const CREATOR_B = DiscordAccountIdSchema.parse("400000000000006777");
const CHAN_A1 = testChannelId("677701");
const CHAN_A2 = testChannelId("677702");
const CHAN_B1 = testChannelId("677703");

const stubs = vi.hoisted(() => ({
  send: vi.fn(),
}));
const world = vi.hoisted(
  (): {
    matchPayload: RawMatch | undefined;
    prematchPayload: RawCurrentGameInfo | undefined;
    channelGuilds: Map<string, DiscordGuildId>;
    ranksByPuuid: Map<string, Rank>;
    renderedModels: unknown[];
  } => ({
    matchPayload: undefined,
    prematchPayload: undefined,
    channelGuilds: new Map<string, DiscordGuildId>(),
    ranksByPuuid: new Map<string, Rank>(),
    renderedModels: [],
  }),
);

vi.mock("#src/discord/utils/channel.ts", () => ({
  fetchChannelForDelivery: (channelId: DiscordChannelId) =>
    Promise.resolve(
      world.channelGuilds.has(channelId)
        ? { guildId: world.channelGuilds.get(channelId) }
        : null,
    ),
}));
vi.mock("#src/discord/client.ts", () => ({ client: {} }));
vi.mock("#src/discord/utils/dm.ts", () => ({ sendDM: vi.fn() }));
vi.mock("#src/league/discord/channel.ts", async () => {
  const { channelModuleWithSend } =
    await import("#src/temporal/notification-lane/notification-delivery.test-fixtures.ts");
  return await channelModuleWithSend(stubs.send);
});
vi.mock("#src/league/clash/access.ts", () => ({
  clashSurfaceEnabledForGuild: () => Promise.resolve(false),
  clashSurfaceEnabledForPuuids: () => Promise.resolve(false),
}));
vi.mock("#src/tips/tip-selection.ts", () => ({
  selectTip: () => Promise.resolve(undefined),
}));
vi.mock("#src/evidence/matches.ts", () => ({
  resolveCanonicalMatch: () =>
    Promise.resolve(
      world.matchPayload === undefined
        ? { kind: "unavailable", reason: "no test fixture" }
        : { kind: "available", value: world.matchPayload },
    ),
}));
vi.mock("#src/report-lake/receipted-archive.ts", () => ({
  readArchivedPrematchSnapshot: () => {
    if (world.prematchPayload === undefined) {
      return Promise.reject(new Error("No prematch fixture configured"));
    }
    return Promise.resolve(world.prematchPayload);
  },
}));
vi.mock("#src/league/model/rank.ts", () => ({
  getRanks: (player: { league: { leagueAccount: { puuid: LeaguePuuid } } }) => {
    const solo = world.ranksByPuuid.get(player.league.leagueAccount.puuid);
    return Promise.resolve({ solo, flex: undefined, ranked5s: undefined });
  },
}));
vi.mock("#src/league/tasks/prematch/loading-screen-builder.ts", async () => {
  const actual = await vi.importActual<typeof LoadingScreenBuilderModule>(
    "#src/league/tasks/prematch/loading-screen-builder.ts",
  );
  return {
    ...actual,
    fetchParticipantRanks: (gameInfo: RawCurrentGameInfo) =>
      Promise.resolve(
        new Map(
          gameInfo.participants.flatMap((participant) =>
            participant.puuid === null
              ? []
              : [
                  [
                    participant.puuid,
                    {
                      status: "available" as const,
                      ranks: {
                        solo: undefined,
                        flex: undefined,
                        ranked5s: undefined,
                      },
                    },
                  ],
                ],
          ),
        ),
      ),
  };
});
vi.mock("#src/league/tasks/prematch/client-bot-roster.ts", () => ({
  readClientObservedBots: () => Promise.resolve([]),
}));
vi.mock(
  "#src/league/tasks/postmatch/match-report-image.ts",
  async (importOriginal) => {
    const actual = await importOriginal<typeof ReportImageModule>();
    return {
      ...actual,
      createMatchImage: (model: unknown, matchId: RiotMatchId) => {
        world.renderedModels.push(model);
        return Promise.resolve(actual.attachReportImage(IMAGE, matchId));
      },
    };
  },
);
vi.mock("@scout-for-lol/report", () => ({
  setItemMissHandler: () => {
    // No-op in tests.
  },
  loadingScreenToImage: () => Promise.resolve(IMAGE),
}));

const { parseEndOfGameResult } =
  await import("#src/scout-client/canonical/end-of-game-result.ts");
const { buildReceipt, rawArchiveEvidenceCodec, rawArchiveReceiptKind } =
  await import("#src/report-lake/durable-receipts.ts");
const { freezeReportScoreboard } =
  await import("#src/evidence/report-scoreboard.ts");
const { captureOrReuseMatchRankHistory, saveMatchRankHistory } =
  await import("#src/league/model/rank-history.ts");
const { buildPrematchNotificationMessage } =
  await import("#src/temporal/notification/prematch-notification.ts");
const { matchNotificationPreferenceSuppression } =
  await import("#src/temporal/notification/account-preference.ts");
const { requireIntentRecord } =
  await import("#src/temporal/notification-lane/notification-reads.ts");
const { renderNotificationArtifact } =
  await import("#src/temporal/notification-lane/notification-render.ts");
const {
  notificationPreparationKind,
  readPostmatchPreparation,
  readPrematchPreparation,
  serializeNotificationPreparation,
} = await import("#src/temporal/notification-lane/notification-preparation.ts");
const { deliverNotification } =
  await import("#src/temporal/notification-lane/notification-delivery.ts");
const { beginNotificationSend } =
  await import("#src/temporal/notification-lane/notification-transitions.ts");

afterAll(async () => {
  await prisma.$disconnect();
});

async function loadRiftFixture(
  matchId: RiotMatchId,
  overrides?: Partial<RawMatch["info"]>,
): Promise<RawMatch> {
  const raw: unknown = JSON.parse(await Bun.file(RIFT_PATH).text());
  const parsed = RawMatchSchema.parse(raw);
  return RawMatchSchema.parse({
    ...parsed,
    metadata: { ...parsed.metadata, matchId },
    info: { ...parsed.info, ...overrides },
  });
}

async function seedGuildPlayer(args: {
  serverId: DiscordGuildId;
  creatorId: typeof CREATOR_A;
  alias: string;
  puuid: LeaguePuuid;
  channels: DiscordChannelId[];
}) {
  const now = new Date("2026-12-20T00:00:00.000Z");
  const player = await prisma.player.create({
    data: {
      alias: args.alias,
      serverId: args.serverId,
      creatorDiscordId: args.creatorId,
      createdTime: now,
      updatedTime: now,
    },
  });
  await prisma.account.create({
    data: {
      alias: args.alias,
      puuid: args.puuid,
      region: "KOREA",
      playerId: player.id,
      serverId: args.serverId,
      creatorDiscordId: args.creatorId,
      createdTime: now,
      updatedTime: now,
    },
  });
  for (const channelId of args.channels) {
    await prisma.subscription.create({
      data: {
        playerId: player.id,
        channelId,
        serverId: args.serverId,
        creatorDiscordId: args.creatorId,
        createdTime: now,
        updatedTime: now,
      },
    });
  }
  return player;
}

async function seedTwoGuildRosters(args: {
  deftPuuid: LeaguePuuid;
  deokdamPuuid?: LeaguePuuid;
  guildAChannels?: DiscordChannelId[];
}) {
  const playerA = await seedGuildPlayer({
    serverId: GUILD_A,
    creatorId: CREATOR_A,
    alias: "데프트",
    puuid: args.deftPuuid,
    channels: args.guildAChannels ?? [CHAN_A1],
  });
  await seedGuildPlayer({
    serverId: GUILD_B,
    creatorId: CREATOR_B,
    alias: "Ăng deft oiii🦙",
    puuid: args.deftPuuid,
    channels: [CHAN_B1],
  });
  if (args.deokdamPuuid !== undefined) {
    await seedGuildPlayer({
      serverId: GUILD_B,
      creatorId: CREATOR_B,
      alias: "deokdam",
      puuid: args.deokdamPuuid,
      channels: [CHAN_B1],
    });
  }
  return { playerA };
}

async function observe(
  matchId: RiotMatchId,
  puuids: LeaguePuuid[],
): Promise<void> {
  await observeMatch(prisma, {
    matchId,
    platformRoute: platformRouteOf(matchId),
    policy: "FULL",
    deliveryMode: "live",
    matchDataSource: "RIOT",
    owner: { kind: "temporal-v2" },
    promotion: null,
    gameCreatedAt: IsoInstantSchema.parse("2026-12-22T10:00:00.000Z"),
    observedAt: IsoInstantSchema.parse("2026-12-22T10:35:00.000Z"),
    artifacts: { match: null, timeline: null },
  });
  await recordTrackedAccounts(
    prisma,
    puuids.map((puuid) => ({
      matchId,
      puuid,
      playerId: null,
      accountId: null,
      cursorAdvancedAt: null,
    })),
  );
}

async function seedIntent(
  matchId: RiotMatchId,
  kind: NotificationIntentKind,
  channelId: DiscordChannelId,
): Promise<NotificationIntentKey> {
  const key = NotificationIntentKeySchema.parse(
    `${kind}-discord:${matchId}:${channelId}`,
  );
  await upsertIntent(prisma, {
    matchId,
    intent: NotificationIntentSchema.parse({
      key,
      kind,
      origin: { kind: "live" },
      target: { kind: "channel", channelId },
      freshnessDeadline: "2099-01-01T00:00:00.000Z",
      createdAt: "2026-12-22T10:36:00.000Z",
      attemptCount: 0,
      state: { kind: "ready" },
    }),
  });
  return key;
}

beforeEach(async () => {
  vi.useRealTimers();
  await prisma.notificationPresentation.deleteMany();
  await prisma.matchNotificationIntent.deleteMany();
  await prisma.matchProcessingReceipt.deleteMany();
  await prisma.matchTrackedAccount.deleteMany();
  await prisma.matchObservation.deleteMany();
  await prisma.matchReportSnapshot.deleteMany();
  await prisma.matchRankHistory.deleteMany();
  await prisma.subscription.deleteMany();
  await prisma.account.deleteMany();
  await prisma.player.deleteMany();
  world.matchPayload = undefined;
  world.prematchPayload = undefined;
  world.channelGuilds.clear();
  world.channelGuilds.set(CHAN_A1, GUILD_A);
  world.channelGuilds.set(CHAN_A2, GUILD_A);
  world.channelGuilds.set(CHAN_B1, GUILD_B);
  world.ranksByPuuid.clear();
  stubs.send.mockReset();
  stubs.send.mockResolvedValue({ id: "500000000000006777" });
  world.renderedModels.length = 0;
});

test("postmatch reports isolate aliases and tracked players per guild and reuse within a guild", async () => {
  const matchId = RiotMatchIdSchema.parse("KR_6777001");
  const match = await loadRiftFixture(matchId, { queueId: 420 });
  world.matchPayload = match;
  const deftPuuid = LeaguePuuidSchema.parse(match.info.participants[0]?.puuid);
  const deokdamPuuid = LeaguePuuidSchema.parse(
    match.info.participants[1]?.puuid,
  );
  world.ranksByPuuid.set(
    deftPuuid,
    RankSchema.parse({
      tier: "master",
      division: 1,
      lp: 350,
      wins: 120,
      losses: 95,
    }),
  );
  world.ranksByPuuid.set(
    deokdamPuuid,
    RankSchema.parse({
      tier: "grandmaster",
      division: 1,
      lp: 610,
      wins: 140,
      losses: 100,
    }),
  );

  // Guild A tracks only Deft as 데프트 in two channels; Guild B tracks Deft
  // under a different alias and also tracks deokdam.
  await seedTwoGuildRosters({
    deftPuuid,
    deokdamPuuid,
    guildAChannels: [CHAN_A1, CHAN_A2],
  });
  await observe(matchId, [deftPuuid, deokdamPuuid]);

  const intentA1 = await seedIntent(matchId, "postmatch", CHAN_A1);
  const intentA2 = await seedIntent(matchId, "postmatch", CHAN_A2);
  const intentB1 = await seedIntent(matchId, "postmatch", CHAN_B1);

  expect(
    await renderNotificationArtifact({ stage: "dev", intentKey: intentA1 }),
  ).toEqual({ outcome: "rendered" });
  // Sibling channel in Guild A reuses Guild A's guild-scoped preparation.
  expect(
    await renderNotificationArtifact({ stage: "dev", intentKey: intentA2 }),
  ).toEqual({ outcome: "reused" });
  // Guild B prepares its own guild-scoped artifact.
  expect(
    await renderNotificationArtifact({ stage: "dev", intentKey: intentB1 }),
  ).toEqual({ outcome: "rendered" });

  const prepA = await readPostmatchPreparation(matchId, GUILD_A);
  const prepB = await readPostmatchPreparation(matchId, GUILD_B);
  expect(prepA?.artifact).toBe("postmatch");
  expect(prepB?.artifact).toBe("postmatch");
  if (prepA?.artifact !== "postmatch" || prepB?.artifact !== "postmatch") {
    throw new Error("Expected postmatch preparations for both guilds");
  }

  // Guild A sees ONLY 데프트 (1 player, 1 badge) — no cross-server aliases.
  expect(prepA.content).toContain("데프트 finished a ranked solo game");
  expect(prepA.content).not.toContain("Ăng deft oiii🦙");
  expect(prepA.content).not.toContain("deokdam");
  expect(prepA.model.players.map((p) => p.playerConfig.alias)).toEqual([
    "데프트",
  ]);

  // Guild B sees ONLY its own two players and aliases — never 데프트.
  expect(prepB.content).toContain("Ăng deft oiii🦙");
  expect(prepB.content).toContain("deokdam");
  expect(prepB.content).not.toContain("데프트");
  expect(prepB.model.players.map((p) => p.playerConfig.alias).sort()).toEqual(
    ["deokdam", "Ăng deft oiii🦙"].sort(),
  );

  // Deliver both guilds and confirm each Discord message carries only its own roster.
  await deliverNotification({
    stage: "dev",
    intentKey: intentA1,
    attemptNonce: NotificationAttemptNonceSchema.parse("nonce-a1"),
  });
  await deliverNotification({
    stage: "dev",
    intentKey: intentB1,
    attemptNonce: NotificationAttemptNonceSchema.parse("nonce-b1"),
  });
  expect(stubs.send).toHaveBeenCalledTimes(2);
  expect(stubs.send.mock.calls[0]?.[0]).toMatchObject({
    content: prepA.content,
  });
  expect(stubs.send.mock.calls[1]?.[0]).toMatchObject({
    content: prepB.content,
  });
  expect(world.renderedModels).toEqual([prepA.model, prepB.model]);
});

test("second guild reuses captured match rank history instead of clobbering it with later LP", async () => {
  const matchId = RiotMatchIdSchema.parse("KR_6777002");
  const match = await loadRiftFixture(matchId, { queueId: 420 });
  world.matchPayload = match;
  const deftPuuid = LeaguePuuidSchema.parse(match.info.participants[0]?.puuid);
  const rankBefore = RankSchema.parse({
    tier: "master",
    division: 1,
    lp: 330,
    wins: 119,
    losses: 95,
  });
  const rankAfterMatch = RankSchema.parse({
    tier: "master",
    division: 1,
    lp: 350,
    wins: 120,
    losses: 95,
  });
  const rankHoursLater = RankSchema.parse({
    tier: "master",
    division: 1,
    lp: 385,
    wins: 122,
    losses: 95,
  });

  await saveMatchRankHistory({
    matchId: RiotMatchIdSchema.parse("KR_6777000"),
    puuid: deftPuuid,
    queueType: "solo",
    rankBefore: undefined,
    rankAfter: rankBefore,
    matchGameCreationTimestamp: match.info.gameCreation - 3_600_000,
    matchGameEndTimestamp: match.info.gameEndTimestamp - 3_600_000,
    prismaClient: prisma,
    capturedAt: new Date(match.info.gameEndTimestamp - 3_600_000),
  });

  // The report states an LP change only when no ranked reset lies between the
  // two captures, so this one is captured when the game ended, not today.
  holdTestClock(match.info.gameEndTimestamp + 60_000);
  await seedTwoGuildRosters({ deftPuuid });
  await observe(matchId, [deftPuuid]);
  const intentA = await seedIntent(matchId, "postmatch", CHAN_A1);
  const intentB = await seedIntent(matchId, "postmatch", CHAN_B1);

  // Guild A renders right after the match ends (350 LP).
  world.ranksByPuuid.set(deftPuuid, rankAfterMatch);
  await renderNotificationArtifact({ stage: "dev", intentKey: intentA });

  // Player plays more games before Guild B renders (now 385 LP).
  world.ranksByPuuid.set(deftPuuid, rankHoursLater);
  await renderNotificationArtifact({ stage: "dev", intentKey: intentB });

  const prepB = await readPostmatchPreparation(matchId, GUILD_B);
  expect(prepB?.artifact).toBe("postmatch");
  if (prepB?.artifact !== "postmatch" || !("teams" in prepB.model)) {
    throw new Error("Expected standard postmatch preparation for Guild B");
  }
  const playerB = prepB.model.players[0];
  expect(playerB?.playerConfig.alias).toBe("Ăng deft oiii🦙");
  expect(playerB).toMatchObject({
    rankBeforeMatch: rankBefore,
    rankAfterMatch: rankAfterMatch,
    wins: 120,
    losses: 95,
  });

  const stored = await prisma.matchRankHistory.findUniqueOrThrow({
    where: {
      matchId_puuid_queueType: {
        matchId,
        puuid: deftPuuid,
        queueType: "solo",
      },
    },
  });
  expect(JSON.parse(stored.rankAfter ?? "null")).toEqual(rankAfterMatch);
});

test("unsupported-queue notices only include the target guild's aliases", async () => {
  const matchId = RiotMatchIdSchema.parse("KR_6777003");
  const match = await loadRiftFixture(matchId, {
    queueId: 9999,
    gameMode: "NEWMODE",
    gameType: "MATCHED_GAME",
  });
  world.matchPayload = match;
  const deftPuuid = LeaguePuuidSchema.parse(match.info.participants[0]?.puuid);
  const deokdamPuuid = LeaguePuuidSchema.parse(
    match.info.participants[1]?.puuid,
  );

  await seedTwoGuildRosters({ deftPuuid, deokdamPuuid });
  await observe(matchId, [deftPuuid, deokdamPuuid]);

  const intentA = await seedIntent(matchId, "postmatch", CHAN_A1);
  const intentB = await seedIntent(matchId, "postmatch", CHAN_B1);
  await renderNotificationArtifact({ stage: "dev", intentKey: intentA });
  await renderNotificationArtifact({ stage: "dev", intentKey: intentB });

  expect(await readPostmatchPreparation(matchId, GUILD_A)).toEqual({
    artifact: "unsupported-queue",
    riotMatchId: matchId,
    queueId: 9999,
    gameMode: "NEWMODE",
    gameType: "MATCHED_GAME",
    players: ["데프트"],
  });
  const prepB = await readPostmatchPreparation(matchId, GUILD_B);
  expect(prepB?.artifact).toBe("unsupported-queue");
  if (prepB?.artifact !== "unsupported-queue") {
    throw new Error("Expected unsupported-queue preparation for Guild B");
  }
  expect([...prepB.players].sort()).toEqual(
    ["deokdam", "Ăng deft oiii🦙"].sort(),
  );
});

test("frozen scoreboard reports isolate aliases and tracked players per guild", async () => {
  const matchId = RiotMatchIdSchema.parse("NA1_123456789");
  const firstPuuid = LeaguePuuidSchema.parse(
    "scoreboard-observer".padEnd(78, "x"),
  );
  const secondPuuid = LeaguePuuidSchema.parse(
    "scoreboard-teammate".padEnd(78, "y"),
  );
  const scoreboardPayload = structuredClone(classicEndOfGameFixture);
  const firstTeamPlayer = scoreboardPayload.data.teams[0]?.players[0];
  if (firstTeamPlayer === undefined) {
    throw new Error("Expected first player in classic scoreboard fixture");
  }
  firstTeamPlayer.puuid = secondPuuid;
  const result = parseEndOfGameResult({
    matchId,
    payload: scoreboardPayload,
    context: {
      gameData: {
        gameId: 123_456_789,
        queue: { id: 4310, type: "JADE_RANKED_SOLO_5x5", gameMode: "JADE" },
      },
    },
    observer: firstPuuid,
    sourceId: "scoreboard",
  });
  if (result === null) {
    throw new Error("Expected classic scoreboard fixture to parse");
  }

  await seedTwoGuildRosters({
    deftPuuid: firstPuuid,
    deokdamPuuid: secondPuuid,
  });
  await freezeReportScoreboard(matchId, result);

  const intentA = await seedIntent(matchId, "postmatch", CHAN_A1);
  const intentB = await seedIntent(matchId, "postmatch", CHAN_B1);
  await renderNotificationArtifact({ stage: "dev", intentKey: intentA });
  await renderNotificationArtifact({ stage: "dev", intentKey: intentB });

  const prepA = await readPostmatchPreparation(matchId, GUILD_A);
  const prepB = await readPostmatchPreparation(matchId, GUILD_B);
  expect(prepA?.artifact).toBe("postmatch");
  expect(prepB?.artifact).toBe("postmatch");
  if (prepA?.artifact !== "postmatch" || prepB?.artifact !== "postmatch") {
    throw new Error("Expected scoreboard postmatch preparations");
  }
  expect(prepA.model.players.map((p) => p.playerConfig.alias)).toEqual([
    "데프트",
  ]);
  expect(prepA.content).toBe("데프트 finished a League Classic game");
  expect(prepB.model.players.map((p) => p.playerConfig.alias).sort()).toEqual(
    ["deokdam", "Ăng deft oiii🦙"].sort(),
  );
});

async function seedPrematchArchive(
  matchId: RiotMatchId,
  match: RawMatch,
  gameId: number,
): Promise<void> {
  world.prematchPayload = RawCurrentGameInfoSchema.parse({
    gameId,
    gameType: "MATCHED_GAME",
    gameStartTime: Date.parse("2026-12-22T10:00:00.000Z"),
    mapId: 11,
    gameLength: 10,
    platformId: "KR",
    gameMode: "CLASSIC",
    bannedChampions: [],
    gameQueueConfigId: 420,
    observers: { encryptionKey: "test-key" },
    participants: match.info.participants.map((p) => ({
      championId: p.championId,
      perks: { perkIds: [8005], perkStyle: 8000, perkSubStyle: 8100 },
      profileIconId: 1,
      bot: false,
      teamId: p.teamId,
      riotId: `${p.riotIdGameName ?? "Player"}#${p.riotIdTagline ?? "KR1"}`,
      puuid: p.puuid,
      spell1Id: p.summoner1Id,
      spell2Id: p.summoner2Id,
      lastSelectedSkinIndex: 0,
      gameCustomizationObjects: [],
    })),
  });
  await recordReceipt(
    prisma,
    buildReceipt({
      matchId,
      kind: rawArchiveReceiptKind("prematch"),
      recordedAt: new Date("2026-12-22T10:00:05.000Z"),
      evidence: rawArchiveEvidenceCodec.serialize({
        kind: "prematch",
        key: S3ObjectKeySchema.parse(
          `games/2026/12/22/${matchId}/prematch.json`,
        ),
        digest: Sha256DigestSchema.parse("b".repeat(64)),
        bytes: 1024,
        contentType: "application/json",
      }),
    }),
  );
}

test("prematch loading screens and messages isolate aliases and tracked highlights per guild", async () => {
  const matchId = RiotMatchIdSchema.parse("KR_6777005");
  const match = await loadRiftFixture(matchId, { queueId: 420 });
  const deftPuuid = LeaguePuuidSchema.parse(match.info.participants[0]?.puuid);
  const deokdamPuuid = LeaguePuuidSchema.parse(
    match.info.participants[1]?.puuid,
  );
  await seedPrematchArchive(matchId, match, 6_777_005);

  await seedTwoGuildRosters({ deftPuuid, deokdamPuuid });

  const intentA = await seedIntent(matchId, "prematch", CHAN_A1);
  const intentB = await seedIntent(matchId, "prematch", CHAN_B1);
  await renderNotificationArtifact({ stage: "dev", intentKey: intentA });
  await renderNotificationArtifact({ stage: "dev", intentKey: intentB });

  const prepA = await readPrematchPreparation(matchId, {
    guildId: GUILD_A,
    clashEnabled: false,
  });
  const prepB = await readPrematchPreparation(matchId, {
    guildId: GUILD_B,
    clashEnabled: false,
  });
  expect(prepA?.message.kind).toBe("loading-screen");
  expect(prepB?.message.kind).toBe("loading-screen");
  if (
    prepA?.message.kind !== "loading-screen" ||
    prepB?.message.kind !== "loading-screen"
  ) {
    throw new Error("Expected loading-screen prematch preparations");
  }

  expect(prepA.message.content).toBe("데프트 started a ranked solo game");
  expect(
    prepA.message.data.participants
      .filter((participant) => participant.isTrackedPlayer)
      .map((participant) => participant.puuid),
  ).toEqual([deftPuuid]);

  expect(prepB.message.content).toContain("Ăng deft oiii🦙");
  expect(prepB.message.content).toContain("deokdam");
  expect(prepB.message.content).not.toContain("데프트");
  expect(
    prepB.message.data.participants
      .filter((participant) => participant.isTrackedPlayer)
      .map((participant) => participant.puuid)
      .toSorted((left, right) => (left ?? "").localeCompare(right ?? "")),
  ).toEqual(
    [deftPuuid, deokdamPuuid].toSorted((left, right) =>
      left.localeCompare(right),
    ),
  );
});

async function deregisterPlayer(
  playerId: Awaited<ReturnType<typeof seedGuildPlayer>>["id"],
): Promise<void> {
  await prisma.subscription.deleteMany({ where: { playerId } });
  await prisma.account.deleteMany({ where: { playerId } });
}

test("deregistering a guild's account before render retires that guild's intent without affecting other guilds", async () => {
  const matchId = RiotMatchIdSchema.parse("KR_6777006");
  const match = await loadRiftFixture(matchId, { queueId: 420 });
  world.matchPayload = match;
  const deftPuuid = LeaguePuuidSchema.parse(match.info.participants[0]?.puuid);

  const { playerA } = await seedTwoGuildRosters({ deftPuuid });
  await observe(matchId, [deftPuuid]);
  const intentA = await seedIntent(matchId, "postmatch", CHAN_A1);
  const intentB = await seedIntent(matchId, "postmatch", CHAN_B1);

  // Guild A removes Deft before render runs; Guild B keeps tracking Deft.
  await deregisterPlayer(playerA.id);

  expect(
    await renderNotificationArtifact({ stage: "dev", intentKey: intentA }),
  ).toEqual({ outcome: "reused" });
  expect(await readPostmatchPreparation(matchId, GUILD_A)).toBeNull();

  const begunA = await beginNotificationSend({
    stage: "dev",
    intentKey: intentA,
    attemptNonce: NotificationAttemptNonceSchema.parse("nonce-retired-a"),
  });
  expect(begunA.state).toEqual({
    kind: "suppressed",
    reason: "subscription-deleted",
  });

  // Guild B renders and records its own receipt cleanly.
  expect(
    await renderNotificationArtifact({ stage: "dev", intentKey: intentB }),
  ).toEqual({ outcome: "rendered" });
  const receipts = await listReceipts(prisma, { matchId });
  expect(receipts.map((row) => row.receipt.scope)).toEqual([
    { kind: "guild", guildId: GUILD_B },
  ]);
});

test("in-flight pre-deploy global postmatch preparation still delivers cleanly", async () => {
  const matchId = RiotMatchIdSchema.parse("KR_6777007");
  const match = await loadRiftFixture(matchId, { queueId: 420 });
  const deftPuuid = LeaguePuuidSchema.parse(match.info.participants[0]?.puuid);
  await seedGuildPlayer({
    serverId: GUILD_A,
    creatorId: CREATOR_A,
    alias: "데프트",
    puuid: deftPuuid,
    channels: [CHAN_A1],
  });
  await recordReceipt(
    prisma,
    buildReceipt({
      matchId,
      kind: notificationPreparationKind("postmatch"),
      scope: { kind: "global" },
      recordedAt: new Date("2026-12-22T10:36:00.000Z"),
      evidence: serializeNotificationPreparation({
        artifact: "unsupported-queue",
        riotMatchId: matchId,
        queueId: 9999,
        gameMode: "LEGACYMODE",
        gameType: "MATCHED_GAME",
        players: ["데프트"],
      }),
    }),
  );

  const intentA = await seedIntent(matchId, "postmatch", CHAN_A1);
  const delivery = await deliverNotification({
    stage: "dev",
    intentKey: intentA,
    attemptNonce: NotificationAttemptNonceSchema.parse("nonce-legacy-global"),
  });

  expect(delivery).toMatchObject({ outcome: "delivered" });
  expect(stubs.send).toHaveBeenCalledTimes(1);
});

test("legacy S3 prematch artifact path scopes aliases strictly to deliveryGuildId", async () => {
  const matchId = RiotMatchIdSchema.parse("KR_6777008");
  const match = await loadRiftFixture(matchId, { queueId: 420 });
  const deftPuuid = LeaguePuuidSchema.parse(match.info.participants[0]?.puuid);
  const deokdamPuuid = LeaguePuuidSchema.parse(
    match.info.participants[1]?.puuid,
  );
  await seedPrematchArchive(matchId, match, 6_777_008);
  await seedTwoGuildRosters({ deftPuuid, deokdamPuuid });

  const artifact = {
    artifact: "image" as const,
    bytes: new Uint8Array([137, 80, 78, 71, 1, 2, 3]),
  };
  const msgA = await buildPrematchNotificationMessage(matchId, artifact, {
    guildId: GUILD_A,
    clashEnabled: false,
  });
  const msgB = await buildPrematchNotificationMessage(matchId, artifact, {
    guildId: GUILD_B,
    clashEnabled: false,
  });

  expect(msgA.content).toBe("데프트 started a ranked solo game");
  expect(msgB.content).toContain("Ăng deft oiii🦙");
  expect(msgB.content).toContain("deokdam");
  expect(msgB.content).not.toContain("데프트");
});

test("prematch deregistration returns reused without failing when channel keeps another subscription", async () => {
  const matchId = RiotMatchIdSchema.parse("KR_6777009");
  const match = await loadRiftFixture(matchId, { queueId: 420 });
  const deftPuuid = LeaguePuuidSchema.parse(match.info.participants[0]?.puuid);
  const bystanderPuuid = LeaguePuuidSchema.parse("b".repeat(78));
  await seedPrematchArchive(matchId, match, 6_777_009);
  const { playerA } = await seedTwoGuildRosters({ deftPuuid });
  await seedGuildPlayer({
    serverId: GUILD_A,
    creatorId: CREATOR_A,
    alias: "StillTracked",
    puuid: bystanderPuuid,
    channels: [CHAN_A1],
  });

  const intentA = await seedIntent(matchId, "prematch", CHAN_A1);
  // Guild A stops tracking Deft before render runs, while keeping StillTracked in CHAN_A1.
  await deregisterPlayer(playerA.id);

  expect(
    await renderNotificationArtifact({ stage: "dev", intentKey: intentA }),
  ).toEqual({ outcome: "reused" });
  expect(
    await readPrematchPreparation(matchId, {
      guildId: GUILD_A,
      clashEnabled: false,
    }),
  ).toBeNull();
});

test("matchNotificationPreferenceSuppression ignores an unrelated guild's opted-out player", async () => {
  const matchId = RiotMatchIdSchema.parse("KR_6777010");
  const match = await loadRiftFixture(matchId, { queueId: 420 });
  world.matchPayload = match;
  const deftPuuid = LeaguePuuidSchema.parse(match.info.participants[0]?.puuid);
  const deokdamPuuid = LeaguePuuidSchema.parse(
    match.info.participants[1]?.puuid,
  );
  await seedGuildPlayer({
    serverId: GUILD_A,
    creatorId: CREATOR_A,
    alias: "데프트",
    puuid: deftPuuid,
    channels: [CHAN_A1],
  });
  await seedGuildPlayer({
    serverId: GUILD_B,
    creatorId: CREATOR_B,
    alias: "deokdam",
    puuid: deokdamPuuid,
    channels: [CHAN_B1],
  });
  await observe(matchId, [deftPuuid, deokdamPuuid]);
  await prisma.riotAccountPreference.create({
    data: {
      puuid: deokdamPuuid,
      gameName: "deokdam",
      tagLine: "KR1",
      verifiedAt: new Date("2026-12-22T10:00:00.000Z"),
      matchNotificationsEnabled: false,
    },
  });

  const intentA = await seedIntent(matchId, "postmatch", CHAN_A1);
  const intentB = await seedIntent(matchId, "postmatch", CHAN_B1);
  const recordA = await requireIntentRecord(intentA);
  const recordB = await requireIntentRecord(intentB);

  expect(await matchNotificationPreferenceSuppression(recordA, prisma)).toBe(
    undefined,
  );
  expect(await matchNotificationPreferenceSuppression(recordB, prisma)).toBe(
    "recipient-preference",
  );
});

test("captureOrReuseMatchRankHistory uses insert-if-absent so a concurrent undefined lookup cannot overwrite", async () => {
  const matchId = RiotMatchIdSchema.parse("KR_6777011");
  const puuid = LeaguePuuidSchema.parse("r".repeat(78));
  const capturedRank = RankSchema.parse({
    tier: "gold",
    division: 1,
    lp: 84,
    wins: 25,
    losses: 15,
  });
  const endTs = Date.parse("2026-12-22T10:35:00.000Z");

  const first = await captureOrReuseMatchRankHistory({
    matchId,
    puuid,
    queueType: "solo",
    currentRank: capturedRank,
    matchGameCreationTimestamp: Date.parse("2026-12-22T10:00:00.000Z"),
    matchGameEndTimestamp: endTs,
    prismaClient: prisma,
  });
  const second = await captureOrReuseMatchRankHistory({
    matchId,
    puuid,
    queueType: "solo",
    currentRank: undefined,
    matchGameCreationTimestamp: Date.parse("2026-12-22T10:00:00.000Z"),
    matchGameEndTimestamp: endTs,
    prismaClient: prisma,
  });

  expect(first.after).toEqual(capturedRank);
  expect(second.after).toEqual(capturedRank);
  const stored = await prisma.matchRankHistory.findUnique({
    where: { matchId_puuid_queueType: { matchId, puuid, queueType: "solo" } },
  });
  expect(stored?.rankAfter).toBe(JSON.stringify(capturedRank));
});
