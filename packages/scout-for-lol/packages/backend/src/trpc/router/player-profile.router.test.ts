import {
  RiotMatchIdSchema,
  type RiotMatchId,
} from "@scout-for-lol/domain/identity/brands.ts";
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import {
  DiscordAccountIdSchema,
  DiscordGuildIdSchema,
  type DiscordGuildId,
  type LeaguePuuid,
} from "@scout-for-lol/data";
import { createOfflineTrpcHarness } from "#src/testing/test-trpc-caller.ts";
import { resolveLakeDir } from "#src/report-lake/paths.ts";
import {
  resetTestLake,
  writeTestLake,
} from "#src/testing/report-lake/test-report-lake.ts";
import { testPuuid } from "#src/testing/test-ids.ts";

// Offline tRPC harness: real router, no Discord OAuth. See
// src/testing/test-trpc-caller.ts. Must be created before appRouter is imported.
const trpc = await createOfflineTrpcHarness("trpc-player-profile-test");
const { prisma: testPrisma } = trpc;
const { getPlayerRankHistory } =
  await import("#src/lib/player-profile/rank-history.ts");

const guildId = DiscordGuildIdSchema.parse("100000000000000021");
const otherGuildId = DiscordGuildIdSchema.parse("100000000000000022");
const actorDiscordId = DiscordAccountIdSchema.parse("300000000000000021");
const lakeDir = resolveLakeDir();

const MAIN = testPuuid("router-main");
const SMURF = testPuuid("router-smurf");
const gameCreatedAt = new Date(Date.UTC(2026, 4, 17, 12, 0, 0));

async function seedPlayer(options: {
  serverId: DiscordGuildId;
  alias: string;
  puuids: LeaguePuuid[];
}) {
  const now = new Date();
  const player = await testPrisma.player.create({
    data: {
      alias: options.alias,
      serverId: options.serverId,
      creatorDiscordId: actorDiscordId,
      createdTime: now,
      updatedTime: now,
    },
  });
  for (const [index, puuid] of options.puuids.entries()) {
    await testPrisma.account.create({
      data: {
        alias: `${options.alias}-${index.toString()}`,
        puuid,
        region: "AMERICA_NORTH",
        playerId: player.id,
        serverId: options.serverId,
        creatorDiscordId: actorDiscordId,
        riotGameName: `${options.alias}${index.toString()}`,
        riotTagLine: "NA1",
        createdTime: now,
        updatedTime: now,
      },
    });
  }
  return player;
}

function matchFact(options: {
  matchId: RiotMatchId;
  puuid: LeaguePuuid;
  kills: number;
  teamId: number;
  win: boolean;
  playerId: number;
}) {
  return {
    playerId: options.playerId,
    playerAlias: "Router Player",
    matchId: options.matchId,
    puuid: options.puuid,
    queue: "solo",
    win: options.win,
    surrendered: false,
    kills: options.kills,
    deaths: 2,
    assists: 3,
    teamId: options.teamId,
    gameCreationAt: gameCreatedAt,
  };
}

beforeEach(async () => {
  await testPrisma.currentRankSnapshot.deleteMany();
  await testPrisma.matchRankHistory.deleteMany();
  await testPrisma.account.deleteMany({
    where: { serverId: { in: [guildId, otherGuildId] } },
  });
  await testPrisma.player.deleteMany({
    where: { serverId: { in: [guildId, otherGuildId] } },
  });
  await resetTestLake(lakeDir);
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

function goldTwo(lp: number, wins: number): string {
  return JSON.stringify({ tier: "gold", division: 2, lp, wins, losses: 5 });
}

describe("player.profileSummary", () => {
  test("aggregates every account of one player into one profile", async () => {
    await seedPlayer({
      serverId: guildId,
      alias: "Smurfer",
      puuids: [MAIN, SMURF],
    });
    await writeTestLake(lakeDir, {
      serverId: guildId,
      matchFacts: [
        matchFact({
          matchId: RiotMatchIdSchema.parse("NA1_9100000000"),
          puuid: MAIN,
          kills: 5,
          teamId: 100,
          win: true,
          playerId: 1,
        }),
        matchFact({
          matchId: RiotMatchIdSchema.parse("NA1_9100000010"),
          puuid: SMURF,
          kills: 4,
          teamId: 100,
          win: false,
          playerId: 1,
        }),
      ],
    });

    const summary = await trpc
      .authedCaller()
      .player.profileSummary({ guildId, alias: "Smurfer" });

    expect(summary.accountCount).toBe(2);
    expect(summary.recentForm?.games).toBe(2);
    expect(summary.recentForm?.wins).toBe(1);
    // One champion, played on both accounts.
    expect(summary.championPool).toHaveLength(1);
    expect(summary.championPool[0]?.games).toBe(2);
    // Two games is far below the rate threshold and must say so.
    expect(summary.championPool[0]?.lowSample).toBe(true);
    expect(summary.minGamesForRate).toBe(10);
  });

  test("uses the newest value between imported current rank and live rank history", async () => {
    await seedPlayer({ serverId: guildId, alias: "Ranked", puuids: [MAIN] });
    await testPrisma.matchRankHistory.create({
      data: {
        matchId: RiotMatchIdSchema.parse("NA1_9100000080"),
        puuid: MAIN,
        queueType: "solo",
        rankAfter: JSON.stringify({
          tier: "silver",
          division: 1,
          lp: 20,
          wins: 8,
          losses: 7,
        }),
        capturedAt: new Date("2026-08-23T10:00:00.000Z"),
      },
    });
    await testPrisma.currentRankSnapshot.create({
      data: {
        puuid: MAIN,
        soloRank: JSON.stringify({
          tier: "gold",
          division: 4,
          lp: 55,
          wins: 12,
          losses: 9,
        }),
        flexRank: null,
        fetchedAt: new Date("2026-08-23T11:00:00.000Z"),
      },
    });

    const imported = await trpc
      .authedCaller()
      .player.profileSummary({ guildId, alias: "Ranked" });
    expect(imported.ranks.solo).toMatchObject({ tier: "gold", lp: 55 });
    expect(imported.ranks.flex).toBeUndefined();

    await testPrisma.matchRankHistory.create({
      data: {
        matchId: RiotMatchIdSchema.parse("NA1_9100000070"),
        puuid: MAIN,
        queueType: "solo",
        rankAfter: JSON.stringify({
          tier: "platinum",
          division: 4,
          lp: 10,
          wins: 13,
          losses: 9,
        }),
        capturedAt: new Date("2026-08-23T12:00:00.000Z"),
      },
    });

    const live = await trpc
      .authedCaller()
      .player.profileSummary({ guildId, alias: "Ranked" });
    expect(live.ranks.solo).toMatchObject({ tier: "platinum", lp: 10 });

    await testPrisma.matchRankHistory.create({
      data: {
        matchId: RiotMatchIdSchema.parse("NA1_9100000090"),
        puuid: MAIN,
        queueType: "solo",
        rankAfter: null,
        capturedAt: new Date("2026-08-23T13:00:00.000Z"),
      },
    });
    const afterUnavailableLookup = await trpc
      .authedCaller()
      .player.profileSummary({ guildId, alias: "Ranked" });
    expect(afterUnavailableLookup.ranks.solo).toMatchObject({
      tier: "platinum",
      lp: 10,
    });
  });

  test("selects imported current ranks independently across accounts", async () => {
    await seedPlayer({
      serverId: guildId,
      alias: "MultiRanked",
      puuids: [MAIN, SMURF],
    });
    await testPrisma.currentRankSnapshot.createMany({
      data: [
        {
          puuid: MAIN,
          soloRank: null,
          flexRank: JSON.stringify({
            tier: "gold",
            division: 2,
            lp: 40,
            wins: 10,
            losses: 8,
          }),
          fetchedAt: new Date("2026-08-23T10:00:00.000Z"),
        },
        {
          puuid: SMURF,
          soloRank: JSON.stringify({
            tier: "diamond",
            division: 4,
            lp: 20,
            wins: 15,
            losses: 10,
          }),
          flexRank: null,
          fetchedAt: new Date("2026-08-23T11:00:00.000Z"),
        },
      ],
    });

    const summary = await trpc
      .authedCaller()
      .player.profileSummary({ guildId, alias: "MultiRanked" });

    expect(summary.ranks.solo).toMatchObject({ tier: "diamond", lp: 20 });
    expect(summary.ranks.flex).toMatchObject({ tier: "gold", lp: 40 });
  });

  test("refuses a player belonging to another guild", async () => {
    await seedPlayer({
      serverId: otherGuildId,
      alias: "Stranger",
      puuids: [MAIN],
    });

    // Alias lookup is keyed by (serverId, alias); a guild must not reach
    // another server's player, which is what keeps its puuids — and therefore
    // its whole match history — out of this guild's reads.
    await expect(
      trpc.authedCaller().player.profileSummary({ guildId, alias: "Stranger" }),
    ).rejects.toThrow(/not found/i);
  });

  test("rejects an anonymous caller", async () => {
    await seedPlayer({ serverId: guildId, alias: "Solo", puuids: [MAIN] });

    await expect(
      trpc.anonCaller().player.profileSummary({ guildId, alias: "Solo" }),
    ).rejects.toThrow();
  });
});

describe("player.rankHistory", () => {
  const now = new Date("2026-09-20T12:00:00-07:00");

  test("uses match end time, skips null rankAfter, and appends a newer snapshot", async () => {
    await seedPlayer({ serverId: guildId, alias: "Climber", puuids: [MAIN] });
    await testPrisma.matchRankHistory.create({
      data: {
        matchId: RiotMatchIdSchema.parse("NA1_9100000060"),
        puuid: MAIN,
        queueType: "solo",
        rankAfter: JSON.stringify({
          tier: "gold",
          division: 2,
          lp: 10,
          wins: 20,
          losses: 18,
        }),
        matchGameEndAt: new Date("2026-05-02T12:00:00-07:00"),
        capturedAt: new Date("2026-08-01T12:00:00-07:00"),
      },
    });
    await testPrisma.matchRankHistory.create({
      data: {
        matchId: RiotMatchIdSchema.parse("NA1_9100000030"),
        puuid: MAIN,
        queueType: "solo",
        rankAfter: JSON.stringify({
          tier: "emerald",
          division: 4,
          lp: 40,
          wins: 30,
          losses: 24,
        }),
        matchGameEndAt: new Date("2026-08-10T12:00:00-07:00"),
        capturedAt: new Date("2026-08-10T13:00:00-07:00"),
      },
    });
    await testPrisma.matchRankHistory.create({
      data: {
        matchId: RiotMatchIdSchema.parse("NA1_9100000110"),
        puuid: MAIN,
        queueType: "solo",
        rankAfter: null,
        matchGameEndAt: new Date("2026-08-11T12:00:00-07:00"),
        capturedAt: new Date("2026-08-11T13:00:00-07:00"),
      },
    });
    await testPrisma.currentRankSnapshot.create({
      data: {
        puuid: MAIN,
        soloRank: JSON.stringify({
          tier: "emerald",
          division: 3,
          lp: 80,
          wins: 32,
          losses: 24,
        }),
        flexRank: null,
        fetchedAt: new Date("2026-09-19T12:00:00-07:00"),
      },
    });

    const history = await getPlayerRankHistory(
      { guildId, alias: "Climber" },
      now,
    );
    expect(
      history.queues.solo.series[0]?.points.map((point) => point.rank.lp),
    ).toEqual([40, 80]);
    // The newer current snapshot adds a point that no game is behind.
    expect(
      history.queues.solo.series[0]?.points.map((point) => point.kind),
    ).toEqual(["game", "snapshot"]);
    expect(history.queues.solo.previous[0]).toMatchObject({
      splitId: "2026_SEASON_2",
      last: { tier: "gold", lp: 10 },
    });
  });

  test("does not let an older current snapshot rewrite the last match", async () => {
    await seedPlayer({ serverId: guildId, alias: "Stale", puuids: [MAIN] });
    await testPrisma.matchRankHistory.create({
      data: {
        matchId: RiotMatchIdSchema.parse("NA1_9100000020"),
        puuid: MAIN,
        queueType: "flex",
        rankAfter: JSON.stringify({
          tier: "platinum",
          division: 1,
          lp: 1,
          wins: 40,
          losses: 30,
        }),
        matchGameEndAt: new Date("2026-09-01T12:00:00-07:00"),
        capturedAt: new Date("2026-09-01T13:00:00-07:00"),
      },
    });
    await testPrisma.currentRankSnapshot.create({
      data: {
        puuid: MAIN,
        soloRank: null,
        flexRank: JSON.stringify({
          tier: "gold",
          division: 4,
          lp: 0,
          wins: 10,
          losses: 10,
        }),
        fetchedAt: new Date("2026-08-01T12:00:00-07:00"),
      },
    });

    const history = await getPlayerRankHistory(
      { guildId, alias: "Stale" },
      now,
    );
    expect(history.queues.flex.series[0]?.points).toHaveLength(1);
    expect(history.queues.flex.series[0]?.points[0]?.rank).toMatchObject({
      tier: "platinum",
      lp: 1,
    });
  });

  test("does not invent live rank history from an imported current snapshot", async () => {
    await seedPlayer({ serverId: guildId, alias: "Imported", puuids: [MAIN] });
    await testPrisma.currentRankSnapshot.create({
      data: {
        puuid: MAIN,
        soloRank: JSON.stringify({
          tier: "gold",
          division: 1,
          lp: 12,
          wins: 8,
          losses: 4,
        }),
        flexRank: null,
        fetchedAt: new Date("2026-09-19T12:00:00-07:00"),
      },
    });

    const history = await getPlayerRankHistory(
      { guildId, alias: "Imported" },
      now,
    );
    expect(history.queues.solo.series).toEqual([]);
    expect(history.queues.solo.previous).toEqual([]);
  });

  test("refuses another guild's player and an anonymous caller", async () => {
    await seedPlayer({
      serverId: otherGuildId,
      alias: "Stranger",
      puuids: [MAIN],
    });
    await expect(
      trpc.authedCaller().player.rankHistory({ guildId, alias: "Stranger" }),
    ).rejects.toThrow(/not found/i);

    await seedPlayer({ serverId: guildId, alias: "Solo", puuids: [SMURF] });
    await expect(
      trpc.anonCaller().player.rankHistory({ guildId, alias: "Solo" }),
    ).rejects.toThrow();
  });
});

describe("player.matchHistory", () => {
  test("computes kill participation against the whole team", async () => {
    await seedPlayer({ serverId: guildId, alias: "Solo", puuids: [MAIN] });
    await writeTestLake(lakeDir, {
      serverId: guildId,
      matchFacts: [
        matchFact({
          matchId: RiotMatchIdSchema.parse("NA1_9100000100"),
          puuid: MAIN,
          kills: 5,
          teamId: 100,
          win: true,
          playerId: 1,
        }),
      ],
      // Teammates Scout has match rows for but this guild does not track.
      untrackedMatchFacts: [
        matchFact({
          matchId: RiotMatchIdSchema.parse("NA1_9100000100"),
          puuid: testPuuid("router-ally"),
          kills: 5,
          teamId: 100,
          win: true,
          playerId: 91,
        }),
        matchFact({
          matchId: RiotMatchIdSchema.parse("NA1_9100000100"),
          puuid: testPuuid("router-enemy"),
          kills: 7,
          teamId: 200,
          win: false,
          playerId: 92,
        }),
      ],
    });

    const history = await trpc
      .authedCaller()
      .player.matchHistory({ guildId, alias: "Solo", limit: 20 });

    const entry = history.entries[0];
    if (entry === undefined) throw new Error("expected one entry");
    // 5 kills + 3 assists over a team total of 10 kills. A puuid-scoped team
    // query would make this 1.0.
    expect(entry.killParticipation).toBeCloseTo(0.8, 5);
    expect(history.nextCursor).toBeNull();
  });

  test("reports the LP change for a game", async () => {
    await seedPlayer({ serverId: guildId, alias: "Solo", puuids: [MAIN] });
    await writeTestLake(lakeDir, {
      serverId: guildId,
      matchFacts: [
        matchFact({
          matchId: RiotMatchIdSchema.parse("NA1_9100000040"),
          puuid: MAIN,
          kills: 5,
          teamId: 100,
          win: true,
          playerId: 1,
        }),
      ],
    });
    // Stored out of order, so the rank kept with the second game is stale.
    await testPrisma.matchRankHistory.createMany({
      data: [
        {
          matchId: RiotMatchIdSchema.parse("NA1_9100000039"),
          puuid: MAIN,
          queueType: "solo",
          rankAfter: goldTwo(40, 10),
          capturedAt: new Date("2026-09-10T19:00:00Z"),
        },
        {
          matchId: RiotMatchIdSchema.parse("NA1_9100000040"),
          puuid: MAIN,
          queueType: "solo",
          rankBefore: goldTwo(5, 8),
          rankAfter: goldTwo(62, 11),
          capturedAt: new Date("2026-09-10T20:00:00Z"),
        },
      ],
    });

    const history = await trpc
      .authedCaller()
      .player.matchHistory({ guildId, alias: "Solo", limit: 20 });

    expect(history.entries[0]?.leaguePointsDelta).toBe(22);
  });

  test("leaves LP null when the game has no rank snapshot", async () => {
    await seedPlayer({ serverId: guildId, alias: "Solo", puuids: [MAIN] });
    await writeTestLake(lakeDir, {
      serverId: guildId,
      matchFacts: [
        matchFact({
          matchId: RiotMatchIdSchema.parse("NA1_9100000050"),
          puuid: MAIN,
          kills: 5,
          teamId: 100,
          win: true,
          playerId: 1,
        }),
      ],
    });

    const history = await trpc
      .authedCaller()
      .player.matchHistory({ guildId, alias: "Solo", limit: 20 });

    expect(history.entries[0]?.leaguePointsDelta).toBeNull();
  });

  test("returns a cursor only when another page exists", async () => {
    await seedPlayer({ serverId: guildId, alias: "Solo", puuids: [MAIN] });
    await writeTestLake(lakeDir, {
      serverId: guildId,
      matchFacts: [0, 1, 2].map((index) => ({
        ...matchFact({
          matchId: RiotMatchIdSchema.parse(`NA1_${index.toString()}`),
          puuid: MAIN,
          kills: 5,
          teamId: 100,
          win: true,
          playerId: 1,
        }),
        gameCreationAt: new Date(gameCreatedAt.getTime() + index * 60_000),
      })),
    });

    const firstPage = await trpc
      .authedCaller()
      .player.matchHistory({ guildId, alias: "Solo", limit: 2 });
    expect(firstPage.entries).toHaveLength(2);
    const cursor = firstPage.nextCursor;
    if (cursor === null) throw new Error("expected a next cursor");

    const secondPage = await trpc
      .authedCaller()
      .player.matchHistory({ guildId, alias: "Solo", limit: 2, cursor });
    expect(secondPage.entries).toHaveLength(1);
    expect(secondPage.nextCursor).toBeNull();
  });
});
