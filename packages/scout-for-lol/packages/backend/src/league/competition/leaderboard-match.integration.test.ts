import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { RiotMatchIdSchema } from "@scout-for-lol/domain/identity/brands.ts";
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import {
  ChampionIdSchema,
  LeaguePuuidSchema,
  MATCH_LAKE_COLUMNS,
  PlayerIdSchema,
  type CompetitionCriteria,
  type CompetitionGameVariant,
  type CompetitionId,
  type LeaguePuuid,
} from "@scout-for-lol/data";
import { createCompetition } from "#src/database/competition/queries.ts";
import { calculateLeaderboard } from "#src/league/competition/leaderboard.ts";
import { flattenMatch } from "#src/report-lake/flatten.ts";
import { readCurrentBuildDir, resolveLakeDir } from "#src/report-lake/paths.ts";
import { duckDbColumnsSpec } from "#src/report-lake/schema.ts";
import { matchStagingFilePath } from "#src/report-lake/staging.ts";
import { withDuckDBConnection } from "#src/reports/duckdb/instance.ts";
import {
  createCompetitionPlayerFixture,
  resetCompetitionFixtures,
} from "#src/testing/competition-fixtures.ts";
import {
  resetTestLake,
  writeTestLake,
} from "#src/testing/report-lake/test-report-lake.ts";
import { matchRowFromFact } from "#src/testing/report-lake/rows.ts";
import { classicEndOfGameMatch } from "#src/testing/scout-client/end-of-game-fixtures.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";
import {
  testAccountId,
  testChannelId,
  testGuildId,
  testPuuid,
} from "#src/testing/test-ids.ts";

const { prisma } = createTestDatabase("leaderboard-match-parity");
const lakeDir = resolveLakeDir();
const serverId = testGuildId("909090");
const yasuoId = ChampionIdSchema.parse(157);
const ahriId = ChampionIdSchema.parse(103);

const windowStart = new Date("2026-03-01T00:00:00.000Z");
const windowEnd = new Date("2026-03-31T23:59:59.999Z");

let matchCounter = 9_600_000_000;
function nextMatchId() {
  matchCounter += 1;
  return RiotMatchIdSchema.parse(`NA1_${matchCounter.toString()}`);
}

type TestPlayer = {
  id: ReturnType<typeof PlayerIdSchema.parse>;
  alias: string;
  discordId: ReturnType<typeof testAccountId>;
  puuid: LeaguePuuid;
};

async function createPlayer(key: string, alias: string): Promise<TestPlayer> {
  const discordId = testAccountId(`909090${key}`);
  const puuid = testPuuid(`leaderboard-parity-${key}`);
  const player = await createCompetitionPlayerFixture(prisma, {
    discordId,
    alias,
    serverId,
    creatorDiscordId: discordId,
    puuid,
  });
  return {
    id: PlayerIdSchema.parse(player.id),
    alias,
    discordId,
    puuid,
  };
}

async function createEndedCompetition(options: {
  criteria: CompetitionCriteria;
  gameVariant?: CompetitionGameVariant;
  startDate?: Date;
  endDate?: Date;
}) {
  return await createCompetition(prisma, {
    serverId,
    ownerId: testAccountId("909090001"),
    channelId: testChannelId("909090002"),
    title: `Parity ${options.criteria.type}`,
    description: "DuckDB leaderboard parity test",
    visibility: "OPEN",
    maxParticipants: 50,
    ...(options.gameVariant === undefined
      ? {}
      : { gameVariant: options.gameVariant }),
    dates: {
      type: "FIXED_DATES",
      startDate: options.startDate ?? windowStart,
      endDate: options.endDate ?? windowEnd,
    },
    criteria: options.criteria,
  });
}

async function joinPlayers(
  competitionId: CompetitionId,
  players: readonly TestPlayer[],
) {
  await prisma.competitionParticipant.createMany({
    data: players.map((player) => ({
      competitionId,
      playerId: player.id,
      status: "JOINED",
      joinedAt: windowStart,
    })),
  });
}

function makeFact(input: {
  player: TestPlayer;
  queue: string | null;
  win: boolean;
  championId?: number;
  gameCreationAt?: Date;
  puuid?: LeaguePuuid;
  matchId?: ReturnType<typeof RiotMatchIdSchema.parse>;
}) {
  return {
    playerId: input.player.id,
    playerAlias: input.player.alias,
    discordId: input.player.discordId,
    matchId: input.matchId ?? nextMatchId(),
    puuid: input.puuid ?? input.player.puuid,
    queue: input.queue,
    win: input.win,
    surrendered: false,
    kills: input.win ? 7 : 2,
    deaths: input.win ? 2 : 7,
    assists: 6,
    championId: input.championId ?? ahriId,
    gameCreationAt:
      input.gameCreationAt ?? new Date("2026-03-15T12:00:00.000Z"),
  };
}

beforeEach(async () => {
  await resetTestLake(lakeDir);
  await resetCompetitionFixtures(prisma);
});

afterAll(async () => {
  await resetTestLake(lakeDir);
  await resetCompetitionFixtures(prisma);
  await prisma.$disconnect();
});

describe("calculateLeaderboard DuckDB parity — games and wins", () => {
  test("MOST_GAMES_PLAYED scores matching queues, keeps zero-game participants, and breaks ties with shared ranks", async () => {
    const alpha = await createPlayer("101", "Alpha");
    const beta = await createPlayer("102", "Beta");
    const gamma = await createPlayer("103", "Gamma");
    const delta = await createPlayer("104", "Delta");
    const competition = await createEndedCompetition({
      criteria: { type: "MOST_GAMES_PLAYED", queues: ["solo", "flex"] },
    });
    await joinPlayers(competition.id, [alpha, beta, gamma, delta]);

    await writeTestLake(lakeDir, {
      serverId,
      matchFacts: [
        // Alpha: 3 matching (2 solo + 1 flex) + 1 excluded (arena)
        makeFact({ player: alpha, queue: "solo", win: true }),
        makeFact({ player: alpha, queue: "solo", win: false }),
        makeFact({ player: alpha, queue: "flex", win: true }),
        makeFact({ player: alpha, queue: "arena", win: true }),
        // Beta: 2 matching
        makeFact({ player: beta, queue: "solo", win: true }),
        makeFact({ player: beta, queue: "flex", win: false }),
        // Gamma: 2 matching (tied with Beta)
        makeFact({ player: gamma, queue: "solo", win: false }),
        makeFact({ player: gamma, queue: "solo", win: false }),
        // Delta: 0 matching (only aram)
        makeFact({ player: delta, queue: "aram", win: true }),
      ],
    });

    const leaderboard = await calculateLeaderboard(prisma, competition);

    expect(leaderboard).toHaveLength(4);
    expect(leaderboard[0]).toMatchObject({
      playerId: alpha.id,
      playerName: "Alpha",
      score: 3,
      rank: 1,
      discordId: alpha.discordId,
      metadata: { participantStatus: "JOINED" },
    });
    // Beta and Gamma tied at 2 -> both rank 2; Delta at 0 -> rank 4
    expect(
      leaderboard.slice(1, 3).map((e) => ({ score: e.score, rank: e.rank })),
    ).toEqual([
      { score: 2, rank: 2 },
      { score: 2, rank: 2 },
    ]);
    expect(leaderboard[3]).toMatchObject({
      playerId: delta.id,
      playerName: "Delta",
      score: 0,
      rank: 4,
      metadata: { participantStatus: "JOINED" },
    });
  });

  test("MOST_WINS_PLAYER preserves wins/games/losses metadata for winners, loss-only players, and zero-game players", async () => {
    const winner = await createPlayer("201", "Winner");
    const lossOnly = await createPlayer("202", "LossOnly");
    const idle = await createPlayer("203", "Idle");
    const competition = await createEndedCompetition({
      criteria: { type: "MOST_WINS_PLAYER", queues: ["solo"] },
    });
    await joinPlayers(competition.id, [winner, lossOnly, idle]);

    await writeTestLake(lakeDir, {
      serverId,
      matchFacts: [
        makeFact({ player: winner, queue: "solo", win: true }),
        makeFact({ player: winner, queue: "solo", win: true }),
        makeFact({ player: winner, queue: "solo", win: false }),
        makeFact({ player: lossOnly, queue: "solo", win: false }),
        makeFact({ player: lossOnly, queue: "solo", win: false }),
      ],
    });

    const leaderboard = await calculateLeaderboard(prisma, competition);

    expect(leaderboard).toHaveLength(3);
    expect(leaderboard[0]).toMatchObject({
      playerId: winner.id,
      score: 2,
      rank: 1,
      metadata: { wins: 2, games: 3, losses: 1, participantStatus: "JOINED" },
    });
    const lossEntry = leaderboard.find((e) => e.playerId === lossOnly.id);
    expect(lossEntry).toMatchObject({
      score: 0,
      rank: 2,
      metadata: { wins: 0, games: 2, losses: 2, participantStatus: "JOINED" },
    });
    const idleEntry = leaderboard.find((e) => e.playerId === idle.id);
    expect(idleEntry).toMatchObject({
      score: 0,
      rank: 2,
      metadata: { wins: 0, games: 0, losses: 0, participantStatus: "JOINED" },
    });
  });
});

describe("calculateLeaderboard DuckDB parity — champion and win rate", () => {
  test("MOST_WINS_CHAMPION filters by championId and includes championId/wins/games/losses metadata", async () => {
    const main = await createPlayer("301", "YasuoMain");
    const dabbler = await createPlayer("302", "Dabbler");
    const otherOnly = await createPlayer("303", "AhriOnly");
    const competition = await createEndedCompetition({
      criteria: {
        type: "MOST_WINS_CHAMPION",
        championId: yasuoId,
        queues: ["solo"],
      },
    });
    await joinPlayers(competition.id, [main, dabbler, otherOnly]);

    await writeTestLake(lakeDir, {
      serverId,
      matchFacts: [
        makeFact({
          player: main,
          queue: "solo",
          win: true,
          championId: yasuoId,
        }),
        makeFact({
          player: main,
          queue: "solo",
          win: true,
          championId: yasuoId,
        }),
        makeFact({
          player: main,
          queue: "solo",
          win: false,
          championId: yasuoId,
        }),
        // Non-matching champion win should be ignored
        makeFact({
          player: main,
          queue: "solo",
          win: true,
          championId: ahriId,
        }),
        // Dabbler: 1 Yasuo win, 2 Ahri wins
        makeFact({
          player: dabbler,
          queue: "solo",
          win: true,
          championId: yasuoId,
        }),
        makeFact({
          player: dabbler,
          queue: "solo",
          win: true,
          championId: ahriId,
        }),
        makeFact({
          player: dabbler,
          queue: "solo",
          win: true,
          championId: ahriId,
        }),
        // OtherOnly: 0 Yasuo games
        makeFact({
          player: otherOnly,
          queue: "solo",
          win: true,
          championId: ahriId,
        }),
      ],
    });

    const leaderboard = await calculateLeaderboard(prisma, competition);

    expect(leaderboard).toHaveLength(3);
    expect(leaderboard[0]).toMatchObject({
      playerId: main.id,
      score: 2,
      rank: 1,
      metadata: {
        championId: yasuoId,
        wins: 2,
        games: 3,
        losses: 1,
        participantStatus: "JOINED",
      },
    });
    expect(leaderboard[1]).toMatchObject({
      playerId: dabbler.id,
      score: 1,
      rank: 2,
      metadata: {
        championId: yasuoId,
        wins: 1,
        games: 1,
        losses: 0,
        participantStatus: "JOINED",
      },
    });
    expect(leaderboard[2]).toMatchObject({
      playerId: otherOnly.id,
      score: 0,
      rank: 3,
      metadata: {
        championId: yasuoId,
        wins: 0,
        games: 0,
        losses: 0,
        participantStatus: "JOINED",
      },
    });
  });

  test("HIGHEST_WIN_RATE enforces minGames threshold, includes 0% win-rate qualifiers, and omits under-threshold players", async () => {
    const highWr = await createPlayer("401", "HighWR");
    const midWr = await createPlayer("402", "MidWR");
    const zeroWr = await createPlayer("403", "ZeroWR");
    const belowMin = await createPlayer("404", "BelowMin");
    const noGames = await createPlayer("405", "NoGames");
    const competition = await createEndedCompetition({
      criteria: { type: "HIGHEST_WIN_RATE", minGames: 3, queues: ["solo"] },
    });
    await joinPlayers(competition.id, [
      highWr,
      midWr,
      zeroWr,
      belowMin,
      noGames,
    ]);

    await writeTestLake(lakeDir, {
      serverId,
      matchFacts: [
        // HighWR: 3/4 = 0.75
        makeFact({ player: highWr, queue: "solo", win: true }),
        makeFact({ player: highWr, queue: "solo", win: true }),
        makeFact({ player: highWr, queue: "solo", win: true }),
        makeFact({ player: highWr, queue: "solo", win: false }),
        // MidWR: 2/4 = 0.5
        makeFact({ player: midWr, queue: "solo", win: true }),
        makeFact({ player: midWr, queue: "solo", win: true }),
        makeFact({ player: midWr, queue: "solo", win: false }),
        makeFact({ player: midWr, queue: "solo", win: false }),
        // ZeroWR: 0/3 = 0.0 (meets minGames=3!)
        makeFact({ player: zeroWr, queue: "solo", win: false }),
        makeFact({ player: zeroWr, queue: "solo", win: false }),
        makeFact({ player: zeroWr, queue: "solo", win: false }),
        // BelowMin: 2/2 = 1.0 (below minGames=3 -> excluded!)
        makeFact({ player: belowMin, queue: "solo", win: true }),
        makeFact({ player: belowMin, queue: "solo", win: true }),
      ],
    });

    const leaderboard = await calculateLeaderboard(prisma, competition);

    expect(leaderboard).toHaveLength(3);
    expect(leaderboard[0]).toMatchObject({
      playerId: highWr.id,
      score: 0.75,
      rank: 1,
      metadata: {
        wins: 3,
        games: 4,
        losses: 1,
        winRate: 0.75,
        participantStatus: "JOINED",
      },
    });
    expect(leaderboard[1]).toMatchObject({
      playerId: midWr.id,
      score: 0.5,
      rank: 2,
      metadata: {
        wins: 2,
        games: 4,
        losses: 2,
        winRate: 0.5,
        participantStatus: "JOINED",
      },
    });
    expect(leaderboard[2]).toMatchObject({
      playerId: zeroWr.id,
      score: 0,
      rank: 3,
      metadata: {
        wins: 0,
        games: 3,
        losses: 3,
        winRate: 0,
        participantStatus: "JOINED",
      },
    });
  });
});

describe("calculateLeaderboard DuckDB parity — participants, variants, and dates", () => {
  test("scores LEFT participants across the full window, excludes INVITED and non-participants, and aggregates multiple accounts", async () => {
    const joined = await createPlayer("501", "Joined");
    const leftPlayer = await createPlayer("502", "LeftMidway");
    const invited = await createPlayer("503", "InvitedNeverJoined");
    const outsider = await createPlayer("504", "Outsider");
    const smurfPuuid = testPuuid("leaderboard-parity-501-smurf");
    await prisma.account.create({
      data: {
        alias: "JoinedSmurf",
        puuid: smurfPuuid,
        region: "AMERICA_NORTH",
        playerId: joined.id,
        serverId,
        creatorDiscordId: joined.discordId,
        createdTime: windowStart,
        updatedTime: windowStart,
      },
    });

    const competition = await createEndedCompetition({
      criteria: { type: "MOST_GAMES_PLAYED", queues: ["solo"] },
    });
    const leftAt = new Date("2026-03-10T00:00:00.000Z");
    await prisma.competitionParticipant.createMany({
      data: [
        {
          competitionId: competition.id,
          playerId: joined.id,
          status: "JOINED",
          joinedAt: windowStart,
        },
        {
          competitionId: competition.id,
          playerId: leftPlayer.id,
          status: "LEFT",
          joinedAt: windowStart,
          leftAt,
        },
        {
          competitionId: competition.id,
          playerId: invited.id,
          status: "INVITED",
          joinedAt: null,
        },
      ],
    });

    await writeTestLake(lakeDir, {
      serverId,
      matchFacts: [
        // Joined: 1 game on main + 1 game on smurf = 2 games
        makeFact({
          player: joined,
          queue: "solo",
          win: true,
          gameCreationAt: new Date("2026-03-05T12:00:00.000Z"),
        }),
        makeFact({
          player: joined,
          puuid: smurfPuuid,
          queue: "solo",
          win: true,
          gameCreationAt: new Date("2026-03-12T12:00:00.000Z"),
        }),
        // Out-of-window matches for Joined (before start & after end) -> excluded
        makeFact({
          player: joined,
          queue: "solo",
          win: true,
          gameCreationAt: new Date("2026-02-28T23:59:59.000Z"),
        }),
        makeFact({
          player: joined,
          queue: "solo",
          win: true,
          gameCreationAt: new Date("2026-04-01T00:00:01.000Z"),
        }),
        // Left player: 1 before leftAt + 2 after leftAt -> all 3 counted in full window
        makeFact({
          player: leftPlayer,
          queue: "solo",
          win: true,
          gameCreationAt: new Date("2026-03-05T12:00:00.000Z"),
        }),
        makeFact({
          player: leftPlayer,
          queue: "solo",
          win: true,
          gameCreationAt: new Date("2026-03-15T12:00:00.000Z"),
        }),
        makeFact({
          player: leftPlayer,
          queue: "solo",
          win: false,
          gameCreationAt: new Date("2026-03-20T12:00:00.000Z"),
        }),
        // Invited and Outsider games -> must not appear
        makeFact({ player: invited, queue: "solo", win: true }),
        makeFact({ player: outsider, queue: "solo", win: true }),
      ],
    });

    const leaderboard = await calculateLeaderboard(prisma, competition);

    expect(leaderboard).toHaveLength(2);
    expect(leaderboard[0]).toMatchObject({
      playerId: leftPlayer.id,
      score: 3,
      rank: 1,
      metadata: {
        participantStatus: "LEFT",
        participantLeftAt: leftAt.toISOString(),
      },
    });
    expect(leaderboard[1]).toMatchObject({
      playerId: joined.id,
      score: 2,
      rank: 2,
      metadata: { participantStatus: "JOINED" },
    });
  });

  test("interprets ALL queue filter within MODERN vs CLASSIC gameVariant and excludes null queues", async () => {
    const player = await createPlayer("601", "VariantPlayer");
    const modernComp = await createEndedCompetition({
      criteria: { type: "MOST_GAMES_PLAYED", queues: ["ALL"] },
      gameVariant: "MODERN",
    });
    const classicComp = await createEndedCompetition({
      criteria: { type: "MOST_GAMES_PLAYED", queues: ["ALL"] },
      gameVariant: "CLASSIC",
    });
    await joinPlayers(modernComp.id, [player]);
    await joinPlayers(classicComp.id, [player]);

    await writeTestLake(lakeDir, {
      serverId,
      matchFacts: [
        makeFact({ player, queue: "solo", win: true }),
        makeFact({ player, queue: "arena", win: true }),
        makeFact({ player, queue: "aram", win: false }),
        makeFact({ player, queue: "classic", win: true }),
        makeFact({ player, queue: "classic aram mayhem", win: true }),
        makeFact({ player, queue: null, win: true }),
      ],
    });

    const modernBoard = await calculateLeaderboard(prisma, modernComp);
    const classicBoard = await calculateLeaderboard(prisma, classicComp);

    expect(modernBoard[0]?.score).toBe(3);
    expect(classicBoard[0]?.score).toBe(2);
  });

  test("handles CANCELLED competitions whose startDate is in the future without throwing", async () => {
    const player = await createPlayer("701", "FuturePlayer");
    const futureStart = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const futureEnd = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
    const competition = await createEndedCompetition({
      criteria: { type: "MOST_GAMES_PLAYED", queues: ["solo"] },
      startDate: futureStart,
      endDate: futureEnd,
    });
    await prisma.competition.update({
      where: { id: competition.id },
      data: { isCancelled: true },
    });
    await joinPlayers(competition.id, [player]);

    const leaderboard = await calculateLeaderboard(prisma, {
      ...competition,
      isCancelled: true,
    });

    expect(leaderboard).toHaveLength(1);
    expect(leaderboard[0]?.score).toBe(0);
    expect(leaderboard[0]?.rank).toBe(1);
  });
});

describe("calculateLeaderboard DuckDB parity — end-of-game and Parquet/staging union", () => {
  test("scores flattened Classic end-of-game matches across all four match criteria", async () => {
    const endOfGame = await classicEndOfGameMatch();
    const winnerParticipant = endOfGame.info.participants.find((p) => p.win);
    const loserParticipant = endOfGame.info.participants.find((p) => !p.win);
    if (
      winnerParticipant?.puuid === null ||
      winnerParticipant?.puuid === undefined ||
      loserParticipant?.puuid === null ||
      loserParticipant?.puuid === undefined
    ) {
      throw new Error("Expected classic end-of-game participants with PUUIDs");
    }

    const winnerPuuid = LeaguePuuidSchema.parse(winnerParticipant.puuid);
    const loserPuuid = LeaguePuuidSchema.parse(loserParticipant.puuid);
    const winner = await createCompetitionPlayerFixture(prisma, {
      discordId: testAccountId("909090801"),
      alias: "ClassicWinner",
      serverId,
      creatorDiscordId: testAccountId("909090801"),
      puuid: winnerPuuid,
    });
    const loser = await createCompetitionPlayerFixture(prisma, {
      discordId: testAccountId("909090802"),
      alias: "ClassicLoser",
      serverId,
      creatorDiscordId: testAccountId("909090802"),
      puuid: loserPuuid,
    });

    const matchStart = new Date(endOfGame.info.gameStartTimestamp);
    const startDate = new Date(matchStart.getTime() - 60_000);
    const endDate = new Date(matchStart.getTime() + 60_000);

    // Seed accounts.parquet via writeTestLake, then stage the exact flattened end-of-game rows.
    await writeTestLake(lakeDir, {
      serverId,
      matchFacts: [
        makeFact({
          player: {
            id: PlayerIdSchema.parse(winner.id),
            alias: "ClassicWinner",
            discordId: testAccountId("909090801"),
            puuid: winnerPuuid,
          },
          queue: "solo",
          win: true,
          gameCreationAt: new Date("2020-01-01T00:00:00.000Z"),
        }),
        makeFact({
          player: {
            id: PlayerIdSchema.parse(loser.id),
            alias: "ClassicLoser",
            discordId: testAccountId("909090802"),
            puuid: loserPuuid,
          },
          queue: "solo",
          win: false,
          gameCreationAt: new Date("2020-01-01T00:00:00.000Z"),
        }),
      ],
    });
    const flattened = flattenMatch(endOfGame);
    await Bun.write(
      matchStagingFilePath(lakeDir, endOfGame.metadata.matchId),
      `${flattened.map((row) => JSON.stringify(row)).join("\n")}\n`,
    );

    const participants = [
      {
        id: PlayerIdSchema.parse(winner.id),
        alias: "ClassicWinner",
        discordId: testAccountId("909090801"),
        puuid: winnerPuuid,
      },
      {
        id: PlayerIdSchema.parse(loser.id),
        alias: "ClassicLoser",
        discordId: testAccountId("909090802"),
        puuid: loserPuuid,
      },
    ];

    const criteriaCases: {
      criteria: CompetitionCriteria;
      variant: CompetitionGameVariant;
      expected: { winner: number; loser: number };
    }[] = [
      {
        criteria: { type: "MOST_GAMES_PLAYED", queues: ["classic"] },
        variant: "CLASSIC",
        expected: { winner: 1, loser: 1 },
      },
      {
        criteria: { type: "MOST_GAMES_PLAYED", queues: ["ALL"] },
        variant: "CLASSIC",
        expected: { winner: 1, loser: 1 },
      },
      {
        criteria: { type: "MOST_WINS_PLAYER", queues: ["classic"] },
        variant: "CLASSIC",
        expected: { winner: 1, loser: 0 },
      },
      {
        criteria: {
          type: "MOST_WINS_CHAMPION",
          championId: ChampionIdSchema.parse(winnerParticipant.championId),
          queues: ["classic"],
        },
        variant: "CLASSIC",
        expected: { winner: 1, loser: 0 },
      },
      {
        criteria: {
          type: "HIGHEST_WIN_RATE",
          minGames: 1,
          queues: ["classic"],
        },
        variant: "CLASSIC",
        expected: { winner: 1, loser: 0 },
      },
      {
        criteria: { type: "MOST_GAMES_PLAYED", queues: ["solo"] },
        variant: "MODERN",
        expected: { winner: 0, loser: 0 },
      },
    ];

    for (const testCase of criteriaCases) {
      const comp = await createEndedCompetition({
        criteria: testCase.criteria,
        gameVariant: testCase.variant,
        startDate,
        endDate,
      });
      await joinPlayers(comp.id, participants);
      const board = await calculateLeaderboard(prisma, comp);
      expect({
        winner: board.find((e) => e.playerId === winner.id)?.score,
        loser: board.find((e) => e.playerId === loser.id)?.score,
      }).toEqual(testCase.expected);
    }
  });

  test("unions published Parquet and live staging NDJSON and deduplicates overlapping matches", async () => {
    const player = await createPlayer("901", "UnionPlayer");
    const competition = await createEndedCompetition({
      criteria: { type: "MOST_WINS_PLAYER", queues: ["solo"] },
    });
    await joinPlayers(competition.id, [player]);

    const sharedMatchId = nextMatchId();
    const parquetOnlyFact = makeFact({ player, queue: "solo", win: true });
    const sharedFact = makeFact({
      player,
      queue: "solo",
      win: false,
      matchId: sharedMatchId,
    });
    const stagingOnlyFact = makeFact({ player, queue: "solo", win: true });

    // Seed accounts.parquet + staging files for sharedMatchId and stagingOnlyFact
    await writeTestLake(lakeDir, {
      serverId,
      matchFacts: [sharedFact, stagingOnlyFact],
    });

    // Write published Parquet containing parquetOnlyFact AND sharedMatchId (overlap!)
    const buildDir = await readCurrentBuildDir(lakeDir);
    if (buildDir === undefined) {
      throw new Error("Expected CURRENT build dir after writeTestLake");
    }
    const matchesParquetDir = path.join(buildDir, "matches", "month=2026-03");
    await mkdir(matchesParquetDir, { recursive: true });
    const parquetRows = [
      matchRowFromFact(parquetOnlyFact),
      matchRowFromFact(sharedFact),
    ];
    const tmpNdjson = path.join(buildDir, "matches-union.ndjson.tmp");
    await Bun.write(
      tmpNdjson,
      `${parquetRows.map((row) => JSON.stringify(row)).join("\n")}\n`,
    );
    await withDuckDBConnection(async (session) => {
      await session.run(
        `COPY (SELECT * FROM read_json($1, format='newline_delimited', columns=${duckDbColumnsSpec(MATCH_LAKE_COLUMNS)})) TO '${path.join(matchesParquetDir, "part-000.parquet")}' (FORMAT PARQUET)`,
        [tmpNdjson],
      );
    });
    await rm(tmpNdjson);

    const leaderboard = await calculateLeaderboard(prisma, competition);

    // 3 distinct matches (parquetOnly win + stagingOnly win + deduplicated shared loss)
    expect(leaderboard).toHaveLength(1);
    expect(leaderboard[0]).toMatchObject({
      playerId: player.id,
      score: 2,
      rank: 1,
      metadata: {
        wins: 2,
        games: 3,
        losses: 1,
        participantStatus: "JOINED",
      },
    });
  });
});
