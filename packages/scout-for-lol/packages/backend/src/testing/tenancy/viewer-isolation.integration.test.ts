import { TRPCError } from "@trpc/server";
import { beforeEach, describe, expect, test } from "vitest";
import { z } from "zod";
import {
  AccountIdSchema,
  DiscordAccountIdSchema,
  DiscordGuildIdSchema,
  RiotMatchIdSchema,
  ScoutUserIdSchema,
  type DiscordAccountId,
  type LeaguePuuid,
  type ScoutUserId,
} from "@scout-for-lol/data";
import {
  addFlagOverride,
  resetFlagOverrides,
} from "#src/configuration/flags.ts";
import {
  ownAccountRef,
  selectOwnedAccounts,
} from "#src/progression/challenges/selectable-accounts.ts";
import { createAuthorizedGuildScope } from "#src/database/tenancy/scope.ts";
import { storeTestUser } from "#src/testing/accounts/stored-user.ts";
import {
  clearConsumerProfileTables,
  configureConsumerProfileFeatureTest,
  registerConsumerProfileFeatureTestLifecycle,
} from "#src/testing/consumer-profile-feature-test.ts";
import { seedConsumerPlayer } from "#src/testing/consumer-player-seed.ts";
import { writeTestLake } from "#src/testing/report-lake/test-report-lake.ts";
import { testPuuid, testScoutUserId } from "#src/testing/test-ids.ts";
import { createOfflineTrpcHarness } from "#src/testing/test-trpc-caller.ts";

/**
 * What each kind of viewer can NOT see. One server tracks Ava, under a private
 * name, and her friend. Ava, Blake (a stranger with a linked Riot account) and
 * Casey (no Discord at all) then ask the same questions.
 */

const SERVER = DiscordGuildIdSchema.parse("100000000000000071");
const feature = configureConsumerProfileFeatureTest([SERVER]);
const trpc = await createOfflineTrpcHarness("viewer-isolation");
const { prisma } = trpc;

const AVA = DiscordAccountIdSchema.parse("300000000000000071");
const BLAKE = DiscordAccountIdSchema.parse("300000000000000072");
const CASEY = ScoutUserIdSchema.parse(`u_${"c".repeat(32)}`);

const AVA_PUUID = testPuuid("isolation-ava");
const FRIEND_PUUID = testPuuid("isolation-friend");
const BLAKE_PUUID = testPuuid("isolation-blake");
const CASEY_PUUID = testPuuid("isolation-casey");

/** What only Ava's server may ever say. */
const PRIVATE_ALIAS = "Secret Nickname";
const FRIEND_ALIAS = "Hidden Friend";
const SERVER_WORDS = [PRIVATE_ALIAS, FRIEND_ALIAS, SERVER, "test-guild"];

let avaRow = 0;
let friendRow = 0;

function setSolo(on: boolean): void {
  resetFlagOverrides("scout_solo_access_enabled");
  if (on) addFlagOverride("scout_solo_access_enabled", true, {});
}

const ava = () => trpc.authedCaller(AVA);
const blake = () => trpc.authedCaller(BLAKE);
const casey = () => trpc.authedCaller(AVA, { id: CASEY, discordId: null });

async function linkRiot(
  ownerId: ScoutUserId,
  puuid: LeaguePuuid,
  gameName: string,
): Promise<void> {
  await prisma.riotAccountPreference.create({
    data: {
      puuid,
      ownerId,
      gameName,
      tagLine: "NA1",
      verifiedAt: new Date(),
    },
  });
}

function game(
  player: { id: number; alias: string },
  puuid: LeaguePuuid,
  match: number,
) {
  return {
    playerId: player.id,
    playerAlias: player.alias,
    matchId: RiotMatchIdSchema.parse(
      `NA1_${(9_700_000_000 + match).toString()}`,
    ),
    puuid,
    riotIdGameName: `In Game ${player.id.toString()}`,
    queue: "solo",
    win: true,
    surrendered: false,
    kills: 5,
    deaths: 2,
    assists: 7,
    championId: 103,
    championName: "Ahri",
    gameCreationAt: new Date(Date.now() - match * 3_600_000),
  };
}

registerConsumerProfileFeatureTestLifecycle({
  feature,
  prepare: async () => {
    await clearConsumerProfileTables(prisma);
    await prisma.riotAccountPreference.deleteMany();
    await prisma.exploreSpend.deleteMany();
    await prisma.exploreConversation.deleteMany();
    await prisma.user.deleteMany();
    await feature.resetLake();
  },
  cleanup: async () => {
    resetFlagOverrides("challenge_runs_enabled");
    resetFlagOverrides("scout_solo_access_enabled");
    await prisma.$disconnect();
  },
});

beforeEach(async () => {
  trpc.setDiscordDown(false);
  setSolo(false);
  feature.enable(SERVER);
  resetFlagOverrides("challenge_runs_enabled");
  addFlagOverride("challenge_runs_enabled", true, {});
  trpc.setMembership([{ guildId: SERVER, asAdmin: false }]);

  await storeTestUser(prisma, AVA);
  await storeTestUser(prisma, BLAKE);
  await prisma.user.create({
    data: { id: CASEY, discordUsername: "casey" },
  });
  await linkRiot(testScoutUserId(AVA), AVA_PUUID, "Ava");
  await linkRiot(testScoutUserId(BLAKE), BLAKE_PUUID, "Blake");
  await linkRiot(CASEY, CASEY_PUUID, "Casey");

  const seed = async (
    alias: string,
    puuid: LeaguePuuid,
    discordId?: DiscordAccountId,
  ) =>
    await seedConsumerPlayer(prisma, AVA, {
      serverId: SERVER,
      alias,
      puuids: [puuid],
      ...(discordId === undefined ? {} : { discordId }),
    });
  const avaPlayer = await seed(PRIVATE_ALIAS, AVA_PUUID, AVA);
  const friend = await seed(FRIEND_ALIAS, FRIEND_PUUID);
  avaRow = avaPlayer.id;
  friendRow = friend.id;
  await writeTestLake(feature.lakeDir, {
    serverId: SERVER,
    matchFacts: [
      game(avaPlayer, AVA_PUUID, 1),
      game(friend, FRIEND_PUUID, 2),
      game(friend, FRIEND_PUUID, 3),
    ],
  });
});

type Caller = ReturnType<typeof trpc.authedCaller>;

function leaveServer(): void {
  trpc.setMembership([]);
}

/** Every page someone with no server is let into, as the app reads it. */
async function everyPage(caller: Caller): Promise<string> {
  const pages = await Promise.all([
    caller.consumerPlayer.status(),
    caller.consumerPlayer.roster(),
    caller.consumerPlayer.search({ query: PRIVATE_ALIAS }),
    caller.consumerPlayer.search({ query: FRIEND_ALIAS }),
    caller.consumerPlayer.multisearch({ riotIds: "Friend#NA1" }),
    caller.consumerPlayer.profileSummary({ playerId: "me" }),
    caller.consumerPlayer.matchHistory({ playerId: "me", limit: 20 }),
    caller.consumerPlayer.rankHistory({ playerId: "me" }),
    caller.consumerHome.overview(),
    caller.consumerChampion.index({}),
    caller.consumerLive.games({}),
    caller.challenge.linkedAccounts(),
    caller.explore.list(),
  ]);
  return JSON.stringify(pages);
}

function expectNothingOf(text: string, words: readonly string[]): void {
  for (const word of words) expect(text).not.toContain(word);
}

async function refusalOf(call: Promise<unknown>): Promise<TRPCError> {
  const [result] = await Promise.allSettled([call]);
  expect(result.status).toBe("rejected");
  return z.object({ reason: z.instanceof(TRPCError) }).parse(result).reason;
}

async function serverViewerPages() {
  return {
    status: await ava().consumerPlayer.status(),
    roster: await ava().consumerPlayer.roster(),
    profile: await ava().consumerPlayer.profileSummary({ playerId: avaRow }),
    friend: await ava().consumerPlayer.profileSummary({ playerId: friendRow }),
    home: await ava().consumerHome.overview(),
    accounts: await ava().challenge.linkedAccounts(),
    explore: await ava().explore.status(),
  };
}

describe("with solo access off", () => {
  test("someone who shares no server is turned away, with the reason", async () => {
    leaveServer();
    expect(await blake().consumerPlayer.status()).toEqual({
      state: "no_shared_guild",
    });
    expect(await refusalOf(blake().consumerHome.overview())).toMatchObject({
      cause: { accessRefusal: "no_shared_server" },
    });
    expect(
      await refusalOf(
        blake().consumerPlayer.profileSummary({ playerId: "me" }),
      ),
    ).toMatchObject({
      cause: { accessRefusal: "no_shared_server" },
    });
    expect(await blake().explore.status()).toMatchObject({
      enabled: false,
      refusal: "no_shared_server",
    });
  });

  test("someone with no Discord is asked for it, and Discord is not", async () => {
    const asked = trpc.discordLookups.length;
    await expect(casey().consumerPlayer.status()).rejects.toThrow();
    await expect(casey().consumerHome.overview()).rejects.toThrow();
    await expect(casey().explore.list()).rejects.toThrow();
    expect(trpc.discordLookups).toHaveLength(asked);
  });

  test("a Discord outage refuses, as it always has", async () => {
    trpc.setDiscordDown(true);
    await expect(ava().consumerPlayer.roster()).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
    await expect(ava().explore.list()).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
  });
});

describe("someone who shares a server", () => {
  test("sees the same pages whichever way the flag is", async () => {
    setSolo(false);
    const off = await serverViewerPages();
    setSolo(true);
    const on = await serverViewerPages();
    expect(on).toEqual(off);
    expect(JSON.stringify(off.roster)).toContain(PRIVATE_ALIAS);
  });

  test("'me' is their server's page about them", async () => {
    const page = await ava().consumerPlayer.profileSummary({ playerId: "me" });
    expect(page.playerId).toBe(avaRow);
  });
});

describe("someone who left the server", () => {
  beforeEach(() => {
    setSolo(true);
    leaveServer();
  });

  test("keeps their own account and loses everything the server said", async () => {
    const text = await everyPage(ava());
    expect(text).toContain("Ava#NA1");
    expectNothingOf(text, SERVER_WORDS);
    expectNothingOf(text, [FRIEND_PUUID, BLAKE_PUUID]);
  });

  test("their own old row is no longer theirs to open", async () => {
    for (const playerId of [avaRow, friendRow]) {
      await expect(
        ava().consumerPlayer.profileSummary({ playerId }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(
        ava().consumerPlayer.matchHistory({ playerId, limit: 20 }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
  });

  test("still sees their own games", async () => {
    const page = await ava().consumerPlayer.matchHistory({
      playerId: "me",
      limit: 20,
    });
    expect(page.entries).toHaveLength(1);
  });
});

describe("a stranger with a linked Riot account", () => {
  beforeEach(() => {
    setSolo(true);
    leaveServer();
  });

  test("sees only themselves", async () => {
    const text = await everyPage(blake());
    expect(text).toContain("Blake#NA1");
    expectNothingOf(text, SERVER_WORDS);
    expectNothingOf(text, ["Ava#NA1", "Casey#NA1", AVA_PUUID, FRIEND_PUUID]);
  });

  test("cannot open anyone's page by number, and is told no more than that", async () => {
    const refusals = await Promise.all(
      [avaRow, friendRow, 987_654].map(async (playerId) => {
        const error = await refusalOf(
          blake().consumerPlayer.profileSummary({ playerId }),
        );
        return `${error.code}: ${error.message}`;
      }),
    );
    expect(new Set(refusals)).toEqual(
      new Set(["NOT_FOUND: Player was not found"]),
    );
  });

  test("sees no games of their own yet, rather than somebody else's", async () => {
    const page = await blake().consumerPlayer.matchHistory({
      playerId: "me",
      limit: 20,
    });
    expect(page.entries).toEqual([]);
  });

  test("cannot name another person's Riot account as theirs", async () => {
    const own = await blake().challenge.linkedAccounts();
    expect(own.map((account) => account.id)).toEqual([
      ownAccountRef(BLAKE_PUUID),
    ]);
    const scope = createAuthorizedGuildScope(
      { id: testScoutUserId(BLAKE), discordId: BLAKE },
      [],
      [{ puuid: BLAKE_PUUID, gameName: "Blake", tagLine: "NA1" }],
    );
    const row = await prisma.account.findFirstOrThrow({
      where: { puuid: FRIEND_PUUID },
    });
    for (const accountId of [
      ownAccountRef(AVA_PUUID),
      AccountIdSchema.parse(row.id),
    ]) {
      await expect(
        selectOwnedAccounts(prisma, scope, [accountId]),
      ).rejects.toThrow("must belong to the signed-in user");
    }
  });

  test("cannot read or see spending of another person in Explore", async () => {
    const conversation = await prisma.exploreConversation.create({
      data: { title: "Ava's chat", userId: testScoutUserId(AVA) },
    });
    await prisma.exploreSpend.create({
      data: {
        runId: "avas-turn",
        ownerId: testScoutUserId(AVA),
        model: "gpt-6-luna",
        month: new Date().toISOString().slice(0, 7),
        reservedMicros: 7_000_000,
        budgetMicros: 7_000_000,
      },
    });
    await expect(
      blake().explore.get({ conversationId: conversation.id, version: 6 }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await blake().explore.list()).toEqual([]);
    const status = await blake().explore.status();
    expect(status).toMatchObject({
      enabled: true,
      spending: { globalUsedMicros: 0, userUsedMicros: 0 },
    });
  });

  test("the player picker offers no server's names", async () => {
    const found = await blake().explore.searchPlayers({ query: PRIVATE_ALIAS });
    expect(found).toEqual([]);
  });
});

describe("someone with no Discord", () => {
  beforeEach(() => {
    setSolo(true);
  });

  test("sees only themselves, and Discord is never asked", async () => {
    const asked = trpc.discordLookups.length;
    const text = await everyPage(casey());
    expect(text).toContain("Casey#NA1");
    expectNothingOf(text, SERVER_WORDS);
    expectNothingOf(text, ["Ava#NA1", "Blake#NA1"]);
    expect(trpc.discordLookups).toHaveLength(asked);
  });

  test("a player row nobody linked is not them", async () => {
    // The friend's row has no Discord ID either; two blanks are not a match.
    const roster = await casey().consumerPlayer.roster();
    expect(roster.players.map((player) => player.playerId)).toEqual(["me"]);
    await expect(
      casey().consumerPlayer.profileSummary({ playerId: friendRow }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("a server's things stay shut to an account id", async () => {
    const calls: (() => Promise<unknown>)[] = [
      () => casey().consumerGuild.server({ guildId: SERVER }),
      () =>
        casey().consumerPlayer.compare({
          leftPlayerId: avaRow,
          rightPlayerId: friendRow,
        }),
      () => casey().player.listPlayers({ guildId: SERVER, limit: 10 }),
      () => casey().player.getPlayer({ guildId: SERVER, alias: PRIVATE_ALIAS }),
      () => casey().subscription.list({ guildId: SERVER, limit: 10 }),
      () => casey().report.list({ guildId: SERVER }),
      () =>
        casey().competition.list({
          guildId: SERVER,
          activeOnly: true,
          limit: 10,
        }),
      () => casey().roles.list({ guildId: SERVER }),
      () => casey().guild.listChannels({ guildId: SERVER }),
    ];
    for (const call of calls) await expect(call()).rejects.toThrow();
  });
});

describe("when Discord is down", () => {
  beforeEach(() => {
    setSolo(true);
    trpc.setDiscordDown(true);
  });

  test("a person's own things stay, and their servers are marked missing", async () => {
    const home = await ava().consumerHome.overview();
    expect(home.servers).toBe("unavailable");
    expect(await ava().consumerPlayer.status()).toMatchObject({
      state: "available",
      servers: "unavailable",
    });
    const text = await everyPage(ava());
    expect(text).toContain("Ava#NA1");
    expectNothingOf(text, SERVER_WORDS);
  });

  test("every page that went ahead without the servers says so", async () => {
    const caller = ava();
    const reads = [
      await caller.consumerPlayer.roster(),
      await caller.consumerPlayer.search({ query: FRIEND_ALIAS }),
      await caller.consumerPlayer.multisearch({ riotIds: "Friend#NA1" }),
      await caller.consumerChampion.index({}),
      await caller.consumerChampion.compare({ championId: 103 }),
      await caller.consumerLive.games({}),
    ];
    for (const read of reads) expect(read.servers).toBe("unavailable");
    // An older tab's list has no way to say so, and must not look complete.
    await expect(caller.consumerLive.list({})).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
    // A friend may be in this game, so it is not "no such game".
    await expect(
      caller.consumerLive.game({
        riotMatchId: RiotMatchIdSchema.parse("NA1_9799999999"),
      }),
    ).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      cause: { accessRefusal: "servers_unavailable" },
    });
    trpc.setDiscordDown(false);
    const back = await caller.consumerPlayer.roster();
    expect(back.servers).toBe("available");
  });

  test("a member reads their own challenges and cannot change them as if alone", async () => {
    const caller = ava();
    expect(await caller.challenge.status()).toEqual({
      enabled: true,
      servers: "unavailable",
    });
    expect(await caller.challenge.runHistory()).toEqual([]);
    const id = globalThis.crypto.randomUUID();
    const own = ownAccountRef(AVA_PUUID);
    expect(await caller.challenge.linkedAccounts()).toMatchObject([
      { id: own, guildId: null },
    ]);
    for (const change of [
      () => caller.challenge.changeAccounts({ runId: id, accountIds: [own] }),
      () =>
        caller.challenge.startRun({
          templateId: id,
          templateVersionId: id,
          accountIds: [own],
          mode: { kind: "clean_slate" },
        }),
    ]) {
      await expect(change()).rejects.toMatchObject({
        code: "SERVICE_UNAVAILABLE",
      });
    }
    expect(await prisma.challengeRun.count()).toBe(0);
  });

  test("a server's page is unavailable, not missing", async () => {
    await expect(
      ava().consumerPlayer.profileSummary({ playerId: friendRow }),
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  });

  test("old chats open and new questions wait, so neither allowance is guessed", async () => {
    expect(await ava().explore.list()).toEqual([]);
    expect(await ava().explore.status()).toEqual({
      enabled: true,
      servers: "unavailable",
      quota: [],
    });
    await expect(
      ava().explore.start({
        conversationId: null,
        question: "Who wins most?",
        attach: { kind: "leaf" },
      }),
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(await prisma.scoutInteractiveRun.count()).toBe(0);
  });
});

test("a linked account has no region, so its LP across a yearly reset is unknown", async () => {
  setSolo(true);
  leaveServer();
  // Ranks fell to Iron on January 8, 2026. Wins only rise, so the reset is the
  // one thing that can say the first change is not real.
  const games = [
    { match: 11, at: "2026-01-07T00:00:00Z", tier: "gold", lp: 40 },
    { match: 12, at: "2026-01-10T00:00:00Z", tier: "iron", lp: 10 },
    { match: 13, at: "2026-01-11T00:00:00Z", tier: "iron", lp: 31 },
  ];
  await feature.resetLake();
  await writeTestLake(feature.lakeDir, {
    serverId: SERVER,
    matchFacts: games.map(({ match, at }) => ({
      ...game({ id: avaRow, alias: PRIVATE_ALIAS }, AVA_PUUID, match),
      gameCreationAt: new Date(at),
    })),
  });
  await prisma.matchRankHistory.createMany({
    data: games.map(({ match, at, tier, lp }) => ({
      matchId: RiotMatchIdSchema.parse(
        `NA1_${(9_700_000_000 + match).toString()}`,
      ),
      puuid: AVA_PUUID,
      queueType: "solo",
      rankAfter: JSON.stringify({
        tier,
        division: 4,
        lp,
        wins: match,
        losses: 0,
      }),
      matchGameEndAt: new Date(at),
      capturedAt: new Date(at),
    })),
  });

  const history = await ava().consumerPlayer.matchHistory({
    playerId: "me",
    limit: 20,
  });

  expect(
    history.entries.map((entry) => [
      entry.leaguePointsDelta,
      entry.account.region,
    ]),
  ).toEqual([
    [21, null],
    [null, null],
    [null, null],
  ]);
});
