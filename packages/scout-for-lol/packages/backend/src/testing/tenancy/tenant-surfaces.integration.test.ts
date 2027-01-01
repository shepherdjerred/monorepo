import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import {
  AccountIdSchema,
  ChallengeContractV1Schema,
  DiscordAccountIdSchema,
  DiscordGuildIdSchema,
  LeaguePuuidSchema,
  RankSchema,
  RiotMatchIdSchema,
} from "@scout-for-lol/data";
import { testScoutUserId } from "#src/testing/test-ids.ts";
import { testServerViewer } from "#src/testing/accounts/viewer-scope.ts";
import { createAuthorizedGuildScope } from "#src/database/tenancy/scope.ts";
import { createCompetitionFixture } from "#src/testing/competition-fixtures.ts";
import { resetChallengeTestTables } from "#src/testing/progression/challenge-fixtures.ts";
import {
  createTestDatabase,
  dropTestDatabase,
  testDatabaseModule,
} from "#src/testing/test-database.ts";

const testDb = createTestDatabase("tenant-surfaces-isolation");
const { prisma } = testDb;

vi.mock("#src/database/index.ts", async () => await testDatabaseModule(prisma));
vi.mock("#src/database/tenancy/unscoped.ts", () => ({
  unscopedPrisma: prisma,
}));

const { createChallengeExploreTools } =
  await import("#src/explore/tools/challenge-tools.ts");
const { validateChallengeDraft, previewChallengeDraft } =
  await import("#src/progression/challenges/drafts.ts");
const { publishChallengeDraft } =
  await import("#src/progression/challenges/catalog.ts");
const { startChallengeRun, changeChallengeRunAccounts, getChallengeRun } =
  await import("#src/progression/challenges/run-store.ts");
const { getLiveGame } = await import("#src/live-roster/live-roster-view.ts");
const { loadPeopleInScope } =
  await import("#src/lib/viewer/people-in-scope.ts");
const { executeReportQuery } =
  await import("#src/reports/query/query-engine.ts");

const GUILD_A = DiscordGuildIdSchema.parse("100000000000006701");
const GUILD_B = DiscordGuildIdSchema.parse("100000000000006702");
const OWNER = DiscordAccountIdSchema.parse("300000000000006701");
const VIEWER = DiscordAccountIdSchema.parse("300000000000006702");
const PUUID_A = LeaguePuuidSchema.parse("a".repeat(78));
const PUUID_B = LeaguePuuidSchema.parse("b".repeat(78));
const NOW = new Date("2026-12-22T12:00:00.000Z");

const peopleOf = async (guildIds: (typeof GUILD_A)[]) =>
  await loadPeopleInScope(
    testServerViewer({
      accountId: testScoutUserId(VIEWER),
      discordId: VIEWER,
      guildIds,
    }),
  );

const SAMPLE_CONTRACT = ChallengeContractV1Schema.parse({
  version: 1,
  evaluatorVersion: "challenge-evaluator-1",
  title: "Win 3 Solo Queue games",
  summary: "Win 3 solo queue games",
  explanation: ["Counts ranked solo victories."],
  matchPredicate: { kind: "result", result: "win" },
  progressGoal: { kind: "count", target: 3 },
});

afterAll(async () => {
  await dropTestDatabase(prisma, testDb.dbPath);
});

beforeEach(async () => {
  await prisma.summonerIndex.deleteMany();
  await prisma.liveGameRoster.deleteMany();
  await prisma.competitionParticipant.deleteMany();
  await prisma.competitionSnapshot.deleteMany();
  await prisma.competition.deleteMany();
  await prisma.subscription.deleteMany();
  await resetChallengeTestTables(prisma, {
    discordId: OWNER,
    discordUsername: "challenge-owner",
  });
});

async function seedOwnedAccounts() {
  const playerA = await prisma.player.create({
    data: {
      alias: "SharedAliasA",
      discordId: OWNER,
      serverId: GUILD_A,
      creatorDiscordId: OWNER,
      createdTime: NOW,
      updatedTime: NOW,
    },
  });
  const accountA = await prisma.account.create({
    data: {
      alias: "SharedAcctA",
      puuid: PUUID_A,
      region: "AMERICA_NORTH",
      playerId: playerA.id,
      serverId: GUILD_A,
      creatorDiscordId: OWNER,
      createdTime: NOW,
      updatedTime: NOW,
    },
  });
  const playerB = await prisma.player.create({
    data: {
      alias: "SecretServerBAlias",
      discordId: OWNER,
      serverId: GUILD_B,
      creatorDiscordId: OWNER,
      createdTime: NOW,
      updatedTime: NOW,
    },
  });
  const accountB = await prisma.account.create({
    data: {
      alias: "SecretServerBAcct",
      puuid: PUUID_B,
      region: "AMERICA_NORTH",
      playerId: playerB.id,
      serverId: GUILD_B,
      creatorDiscordId: OWNER,
      createdTime: NOW,
      updatedTime: NOW,
    },
  });
  await prisma.summonerIndex.create({
    data: {
      puuid: PUUID_B,
      gameName: "PublicRiotName",
      tagLine: "NA1",
      region: "AMERICA_NORTH",
      lastVerifiedAt: NOW,
      createdTime: NOW,
      updatedTime: NOW,
    },
  });
  return { playerA, accountA, playerB, accountB };
}

async function seedPublishedTemplate() {
  const draft = await prisma.challengeDraft.create({
    data: {
      ownerId: testScoutUserId(OWNER),
      contractJson: JSON.stringify(SAMPLE_CONTRACT),
      previewJson: JSON.stringify({ previewed: true }),
      previewedAt: NOW,
      expiresAt: new Date(Date.now() + 60_000),
    },
  });
  return await publishChallengeDraft(prisma, {
    ownerId: testScoutUserId(OWNER),
    draftId: draft.id,
  });
}

describe("Challenges cross-server isolation", () => {
  test("list_challenge_accounts, previewDraft, startRun, and changeAccounts refuse foreign-guild accounts", async () => {
    const { accountA, accountB } = await seedOwnedAccounts();
    const scopeA = createAuthorizedGuildScope(
      { id: testScoutUserId(OWNER), discordId: OWNER },
      [GUILD_A],
    );
    const tools = createChallengeExploreTools({
      scope: scopeA,
      track: async (_name, fn) => await fn(),
    });

    const listed = await tools.list_challenge_accounts.execute?.(
      {},
      { toolCallId: "tc-1", messages: [], context: {} },
    );
    expect(listed).toMatchObject({
      kind: "challenge_accounts",
      data: [
        {
          accountId: accountA.id,
          accountAlias: "SharedAcctA",
          playerAlias: "SharedAliasA",
          guildId: GUILD_A,
        },
      ],
    });
    expect(JSON.stringify(listed)).not.toContain("SecretServerB");

    const draft = await validateChallengeDraft(prisma, {
      ownerId: testScoutUserId(OWNER),
      contract: SAMPLE_CONTRACT,
    });
    await expect(
      previewChallengeDraft(prisma, {
        scope: scopeA,
        draftId: draft.draftId,
        accountIds: [AccountIdSchema.parse(accountB.id)],
        startAt: new Date("2026-12-01T00:00:00.000Z"),
        endAt: NOW,
      }),
    ).rejects.toThrow("Every selected Riot account must belong");

    const published = await seedPublishedTemplate();

    await expect(
      startChallengeRun(prisma, {
        scope: scopeA,
        templateId: published.templateId,
        templateVersionId: published.id,
        accountIds: [AccountIdSchema.parse(accountB.id)],
        mode: { kind: "clean_slate" },
        stage: "dev",
      }),
    ).rejects.toThrow("Every selected Riot account must belong");

    const run = await startChallengeRun(prisma, {
      scope: scopeA,
      templateId: published.templateId,
      templateVersionId: published.id,
      accountIds: [AccountIdSchema.parse(accountA.id)],
      mode: { kind: "clean_slate" },
      stage: "dev",
    });

    await expect(
      changeChallengeRunAccounts(prisma, {
        scope: scopeA,
        runId: run.runId,
        accountIds: [AccountIdSchema.parse(accountB.id)],
        stage: "dev",
      }),
    ).rejects.toThrow("Every selected Riot account must belong");
  });

  test("getChallengeRun redacts non-shared guild aliases to canonical Riot IDs for non-owner viewers", async () => {
    const { accountA, accountB } = await seedOwnedAccounts();
    const ownerBothGuilds = createAuthorizedGuildScope(
      { id: testScoutUserId(OWNER), discordId: OWNER },
      [GUILD_A, GUILD_B],
    );
    const viewerGuildAOnly = createAuthorizedGuildScope(
      { id: testScoutUserId(VIEWER), discordId: VIEWER },
      [GUILD_A],
    );
    const published = await seedPublishedTemplate();
    const started = await startChallengeRun(prisma, {
      scope: ownerBothGuilds,
      templateId: published.templateId,
      templateVersionId: published.id,
      accountIds: [
        AccountIdSchema.parse(accountA.id),
        AccountIdSchema.parse(accountB.id),
      ],
      mode: { kind: "clean_slate" },
      stage: "dev",
    });

    const ownerView = await getChallengeRun(prisma, started.runId);
    expect(
      ownerView.revisions[0]?.accounts
        .map((a) => a.alias)
        .toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(["SecretServerBAcct", "SharedAcctA"]);

    const viewerView = await getChallengeRun(
      prisma,
      started.runId,
      viewerGuildAOnly,
    );
    expect(
      viewerView.revisions[0]?.accounts
        .map((a) => a.alias)
        .toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(["PublicRiotName#NA1", "SharedAcctA"]);
    expect(JSON.stringify(viewerView)).not.toContain("SecretServerB");
  });
});

describe("Live Roster side-channel and determinism isolation", () => {
  test("hides foreign-guild rank, shows recentForm for foreign-tracked players, and resolves multi-guild friends deterministically", async () => {
    const { playerA } = await seedOwnedAccounts();
    const duplicateInB = await prisma.player.create({
      data: {
        alias: "GuildBOverrideAlias",
        discordId: null,
        serverId: GUILD_B,
        creatorDiscordId: OWNER,
        createdTime: NOW,
        updatedTime: NOW,
      },
    });
    await prisma.account.create({
      data: {
        alias: "GuildBOverrideAcct",
        puuid: PUUID_A,
        region: "AMERICA_NORTH",
        playerId: duplicateInB.id,
        serverId: GUILD_B,
        creatorDiscordId: OWNER,
        createdTime: NOW,
        updatedTime: NOW,
      },
    });

    const matchId = RiotMatchIdSchema.parse("NA1_6777901");
    const goldRank = RankSchema.parse({
      tier: "gold",
      division: 2,
      lp: 45,
      wins: 20,
      losses: 15,
    });
    const challengerRank = RankSchema.parse({
      tier: "challenger",
      division: 1,
      lp: 1200,
      wins: 100,
      losses: 40,
    });
    await prisma.liveGameRoster.create({
      data: {
        riotMatchId: matchId,
        gameId: "6777901",
        platform: "NA1",
        queueId: 420,
        gameMode: "CLASSIC",
        gameStartedAt: NOW,
        detectedAt: NOW,
        expiresAt: new Date(NOW.getTime() + 60 * 60 * 1000),
        trackedPuuids: [PUUID_A, PUUID_B],
        participants: [
          {
            puuid: PUUID_A,
            riotId: "PlayerA#NA1",
            teamId: 100,
            championId: 222,
            spell1Id: 4,
            spell2Id: 7,
            keystoneId: 8008,
            primaryTreeId: 8000,
            secondaryTreeId: 8200,
            lane: "adc",
            isTracked: true,
            rank: goldRank,
          },
          {
            puuid: PUUID_B,
            riotId: "PublicRiotName#NA1",
            teamId: 200,
            championId: 81,
            spell1Id: 4,
            spell2Id: 7,
            keystoneId: 8005,
            primaryTreeId: 8000,
            secondaryTreeId: 8200,
            lane: "adc",
            isTracked: true,
            rank: challengerRank,
          },
        ],
        recentForm: {
          [PUUID_A]: {
            status: "fetched",
            games: 5,
            wins: 4,
            streak: { result: "win", length: 2 },
            gamesOnChampion: 2,
            winsOnChampion: 2,
            rank: goldRank,
            fetchedAt: NOW.toISOString(),
          },
          [PUUID_B]: {
            status: "fetched",
            games: 5,
            wins: 3,
            streak: { result: "win", length: 1 },
            gamesOnChampion: 1,
            winsOnChampion: 1,
            rank: challengerRank,
            fetchedAt: NOW.toISOString(),
          },
        },
        recentFormCompletedAt: NOW,
      },
    });

    const viewA = await getLiveGame(
      { people: await peopleOf([GUILD_A]), riotMatchId: matchId, now: NOW },
      prisma,
    );
    expect(viewA).not.toBeNull();
    const pA = viewA?.participants[0];
    const pB = viewA?.participants[1];
    expect(pA?.friend).toEqual({
      playerId: playerA.id,
      alias: "SharedAliasA",
      guildId: GUILD_A,
    });
    expect(pA?.rank).toEqual(goldRank);
    expect(pA?.recentForm).toBeNull();

    expect(pB?.friend).toBeNull();
    expect(pB?.rank).toBeNull();
    expect(pB?.recentForm).toMatchObject({ status: "fetched", wins: 3 });

    const viewBoth = await getLiveGame(
      {
        people: await peopleOf([GUILD_B, GUILD_A]),
        riotMatchId: matchId,
        now: NOW,
      },
      prisma,
    );
    expect(viewBoth?.participants[0]?.friend?.guildId).toBe(GUILD_A);
    expect(viewBoth?.participants[0]?.friend?.alias).toBe("SharedAliasA");
  });
});

describe("Reports competition ownership uniformity", () => {
  test("foreign-guild and missing competition IDs produce the exact same error", async () => {
    const foreignComp = await createCompetitionFixture(prisma, {
      serverId: GUILD_B,
      ownerId: OWNER,
      title: "Guild B Secret Cup",
    });

    const foreignError = await executeReportQuery({
      prisma,
      scope: { kind: "guild", serverId: GUILD_A },
      queryText: `SELECT COUNT(*) AS games FROM competition_match_participants WHERE competition_id = ${foreignComp.id.toString()}`,
      now: NOW,
    }).catch((error: unknown) =>
      error instanceof Error ? error.message : String(error),
    );
    const missingError = await executeReportQuery({
      prisma,
      scope: { kind: "guild", serverId: GUILD_A },
      queryText: `SELECT COUNT(*) AS games FROM competition_match_participants WHERE competition_id = 99999999`,
      now: NOW,
    }).catch((error: unknown) =>
      error instanceof Error ? error.message : String(error),
    );

    expect(foreignError).toBe("Competition not found.");
    expect(missingError).toBe("Competition not found.");
  });
});
