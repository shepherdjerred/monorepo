import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import {
  DareContractSchema,
  DiscordAccountIdSchema,
  DiscordChannelIdSchema,
  DiscordGuildIdSchema,
  LeaguePuuidSchema,
  RiotMatchIdSchema,
  type CanonicalMatch,
  type PlayerConfigEntry,
} from "@scout-for-lol/data";
import { dareSqlContractCore } from "#src/dares/dare-test-fixtures.ts";
import { markLiveChecked } from "#src/database/account-cursors.ts";
import { getPollableRiotAccounts } from "#src/database/player-accounts.ts";
import { capturePostmatchRanksForDares } from "#src/dares/lifecycle/dare-rank-capture.ts";
import {
  createTestDatabase,
  dropTestDatabase,
} from "#src/testing/test-database.ts";

const testDb = createTestDatabase("global-polling-isolation");
const { prisma } = testDb;

const GUILD_A = DiscordGuildIdSchema.parse("100000000000006801");
const GUILD_B = DiscordGuildIdSchema.parse("100000000000006802");
const CREATOR_ID = DiscordAccountIdSchema.parse("300000000000006801");
const CHANNEL_ID = DiscordChannelIdSchema.parse("500000000000000001");
const PUUID_SHARED = LeaguePuuidSchema.parse("a".repeat(78));
const PUUID_ONLY_B = LeaguePuuidSchema.parse("b".repeat(78));
const MATCH_ID = RiotMatchIdSchema.parse("NA1_777001");
const NOW = new Date("2026-09-01T12:00:00.000Z");

function makeSoloCanonicalMatch(
  puuid: ReturnType<typeof LeaguePuuidSchema.parse>,
): CanonicalMatch {
  return {
    metadata: {
      dataVersion: "2",
      matchId: MATCH_ID,
      participants: [puuid],
    },
    info: {
      endOfGameResult: "GameComplete",
      gameCreation: 1_750_000_000_000,
      gameDuration: 1800,
      gameEndTimestamp: 1_750_001_800_000,
      gameId: 777_001,
      gameMode: "CLASSIC",
      gameName: "teambuilder-match-777001",
      gameStartTimestamp: 1_750_000_000_000,
      gameType: "MATCHED_GAME",
      gameVersion: "15.10.1",
      mapId: 11,
      participants: [],
      platformId: "NA1",
      queueId: 420,
      teams: [],
      tournamentCode: "",
    },
  };
}

function makeTrackedConfig(
  alias: string,
  puuid: ReturnType<typeof LeaguePuuidSchema.parse>,
): PlayerConfigEntry {
  return {
    alias,
    league: {
      leagueAccount: {
        puuid,
        region: "AMERICA_NORTH",
      },
    },
    discordAccount: {},
  };
}

afterAll(async () => {
  await dropTestDatabase(prisma, testDb.dbPath);
});

beforeEach(async () => {
  await prisma.currentRankSnapshot.deleteMany();
  await prisma.matchRankHistory.deleteMany();
  await prisma.dare.deleteMany();
  await prisma.account.deleteMany();
  await prisma.player.deleteMany();
});

describe("global polling & cross-guild deduplication", () => {
  test("getPollableRiotAccounts deduplicates multi-guild PUUIDs, merges polling timestamps, and omits aliases", async () => {
    const earlierCheck = new Date("2026-09-01T10:00:00.000Z");
    const laterCheck = new Date("2026-09-01T11:00:00.000Z");
    const earlierMatch = new Date("2026-09-01T08:00:00.000Z");
    const laterMatch = new Date("2026-09-01T09:30:00.000Z");

    const playerA = await prisma.player.create({
      data: {
        alias: "SecretGuildAAlias",
        serverId: GUILD_A,
        creatorDiscordId: CREATOR_ID,
        createdTime: NOW,
        updatedTime: NOW,
      },
    });
    const playerB = await prisma.player.create({
      data: {
        alias: "SecretGuildBAlias",
        serverId: GUILD_B,
        creatorDiscordId: CREATOR_ID,
        createdTime: NOW,
        updatedTime: NOW,
      },
    });
    const playerOnlyB = await prisma.player.create({
      data: {
        alias: "OnlyInB",
        serverId: GUILD_B,
        creatorDiscordId: CREATOR_ID,
        createdTime: NOW,
        updatedTime: NOW,
      },
    });

    await prisma.account.createMany({
      data: [
        {
          alias: "SecretGuildBAlias",
          puuid: PUUID_SHARED,
          region: "AMERICA_NORTH",
          playerId: playerB.id,
          serverId: GUILD_B,
          creatorDiscordId: CREATOR_ID,
          createdTime: NOW,
          updatedTime: NOW,
          lastMatchTime: earlierMatch,
          lastCheckedAt: laterCheck,
          lastLiveCheckedAt: earlierCheck,
        },
        {
          alias: "SecretGuildAAlias",
          puuid: PUUID_SHARED,
          region: "AMERICA_NORTH",
          playerId: playerA.id,
          serverId: GUILD_A,
          creatorDiscordId: CREATOR_ID,
          createdTime: NOW,
          updatedTime: NOW,
          lastMatchTime: laterMatch,
          lastCheckedAt: earlierCheck,
          lastLiveCheckedAt: laterCheck,
        },
        {
          alias: "OnlyInB",
          puuid: PUUID_ONLY_B,
          region: "EU_WEST",
          playerId: playerOnlyB.id,
          serverId: GUILD_B,
          creatorDiscordId: CREATOR_ID,
          createdTime: NOW,
          updatedTime: NOW,
        },
      ],
    });

    const accounts = await getPollableRiotAccounts(
      prisma,
      new Set([GUILD_A, GUILD_B]),
    );

    expect(accounts).toHaveLength(2);
    const shared = accounts.find((entry) => entry.puuid === PUUID_SHARED);
    expect(shared).toEqual({
      puuid: PUUID_SHARED,
      region: "AMERICA_NORTH",
      serverIds: [GUILD_A, GUILD_B],
      lastMatchTime: laterMatch,
      lastCheckedAt: earlierCheck,
      lastLiveCheckedAt: earlierCheck,
    });
    expect("alias" in (shared ?? {})).toBe(false);

    // A live check marks the account in every server, and only its own time.
    await markLiveChecked([PUUID_SHARED], laterCheck, prisma);
    const marked = await getPollableRiotAccounts(
      prisma,
      new Set([GUILD_A, GUILD_B]),
    );
    expect(marked.find((entry) => entry.puuid === PUUID_SHARED)).toEqual({
      ...shared,
      lastLiveCheckedAt: laterCheck,
    });
    expect(
      marked.find((entry) => entry.puuid === PUUID_ONLY_B)?.lastLiveCheckedAt,
    ).toBeUndefined();
  });

  test("capturePostmatchRanksForDares deduplicates multi-guild entries and reports PUUID rather than alias on failure", async () => {
    const activeRankContract = JSON.stringify(
      DareContractSchema.parse({
        ...dareSqlContractCore({
          queryHash: "a".repeat(64),
          maxEligibleGames: 100,
        }),
        activation: {
          kind: "rank",
          queue: "solo",
          goal: { kind: "gain", normalizedLp: 100 },
        },
        activationSnapshot: null,
        targets: [
          {
            key: "T1",
            discordId: CREATOR_ID,
            playerId: 1,
            alias: "SecretGuildAAlias",
            accounts: [
              {
                puuid: PUUID_SHARED,
                trackingStartedAt: "2025-01-01T00:00:00.000Z",
              },
            ],
          },
        ],
        serverId: GUILD_A,
        channelId: CHANNEL_ID,
        revision: 1,
        activationAt: "2025-01-01T00:00:00.000Z",
        deadlineAt: "2027-01-01T00:00:00.000Z",
        deadlineSpec: { kind: "relative", days: 7 },
        originalText: "Gain 100 LP",
        plainLanguage: "Gain 100 LP",
      }),
    );

    await prisma.dare.create({
      data: {
        serverId: GUILD_A,
        channelId: CHANNEL_ID,
        challengerDiscordId: CREATOR_ID,
        dareState: "active",
        contractJson: activeRankContract,
        deadlineAt: new Date("2027-01-01T00:00:00.000Z"),
      },
    });

    const getRank = vi.fn().mockResolvedValue({
      status: "success" as const,
      ranks: { solo: undefined, flex: undefined, ranked5s: undefined },
    });

    const trackedPlayers = [
      makeTrackedConfig("SecretGuildAAlias", PUUID_SHARED),
      makeTrackedConfig("SecretGuildBAlias", PUUID_SHARED),
    ];

    const result = await capturePostmatchRanksForDares(
      {
        matchData: makeSoloCanonicalMatch(PUUID_SHARED),
        trackedPlayers,
        now: NOW,
      },
      { prismaClient: prisma, getRank },
    );

    expect(getRank).toHaveBeenCalledTimes(1);
    expect(result.players).toHaveLength(2);

    const failingGetRank = vi.fn().mockResolvedValue({
      status: "error" as const,
      error: new Error("Riot 503"),
    });
    await expect(
      capturePostmatchRanksForDares(
        {
          matchData: makeSoloCanonicalMatch(PUUID_SHARED),
          trackedPlayers,
          now: NOW,
        },
        { prismaClient: prisma, getRank: failingGetRank },
      ),
    ).rejects.toThrow(
      `Rank capture required by an active Dare failed for ${PUUID_SHARED}.`,
    );
  });
});
