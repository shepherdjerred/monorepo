import { RiotMatchIdSchema } from "@scout-for-lol/domain/identity/brands.ts";
import path from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "#generated/prisma/client/index.js";
import {
  CompetitionIdSchema,
  DiscordAccountIdSchema,
  DiscordChannelIdSchema,
  DiscordGuildIdSchema,
  LeaguePuuidSchema,
  PlayerIdSchema,
  RegionSchema,
  ReportIdSchema,
} from "@scout-for-lol/data";
import { compileScoutQl } from "@scout-for-lol/data/model/scoutql/parse/compile.ts";
import {
  designAuditChampionGames,
  seedDesignAuditChampionFriends,
} from "#src/database/design-audit-champion-fixture.ts";
import { seedDesignAuditClashHistory } from "#src/database/design-audit-clash-fixture.ts";
import { seedDesignAuditFriends } from "#src/database/design-audit-friends-fixture.ts";
import { seedDesignAuditLiveGame } from "#src/testing/design-audit/live-roster.ts";
import { seedDesignAuditPageWeeks } from "#src/database/design-audit-page-weeks.ts";
import {
  designAuditStoryGame,
  seedDesignAuditStoryRank,
} from "#src/database/design-audit-story-fixture.ts";
import { seedDesignAuditPlayerProfile } from "#src/database/design-audit-player-fixture.ts";
import { deriveTestLaneResults } from "#src/testing/report-lake/test-lane-results.ts";
import {
  designAuditMatchFixtures,
  designAuditHistoryFixtures,
} from "#src/database/design-audit-match-fixture.ts";
import {
  resetTestLake,
  writeTestLake,
} from "#src/testing/report-lake/test-report-lake.ts";

const DEFAULT_GUILD_ID = "1337623164146155593";
const DEFAULT_DISCORD_ID = "000000000000000001";
const DEFAULT_PLAYER_ALIAS = "Scout Classic";
const DEFAULT_COMPETITION_ID = 1;
const DEFAULT_PLAYER_ID = 7001;
const DEFAULT_REPORT_ID = 1;
const DEFAULT_DESIGN_AUDIT_LAKE_DIR = "./.design-audit-report-lake";
const DESIGN_AUDIT_EXPLORE_CONVERSATION_ID =
  "1b4e28ba-2fa1-41d2-883f-0016d3cca427";
const DESIGN_AUDIT_EXPLORE_QUESTION_ID = "2c5f39cb-3fb2-52e3-994f-1127e4ddb538";
const DESIGN_AUDIT_EXPLORE_ANSWER_ID = "3d6a4adc-4ac3-63f4-aa5b-2238f5eec649";
const DESIGN_AUDIT_EXPLORE_SHARE_TOKEN = "a".repeat(32);
const STARTER_QUERY = `SELECT COUNT(*) AS games, AVG(win::INT) AS win_rate
FROM match_participants
WHERE game_creation_at >= CURRENT_TIMESTAMP - INTERVAL 30 DAY
GROUP BY player
ORDER BY games DESC
LIMIT 10
RENDER leaderboard`;
const EXPLORE_ANSWER_QUERY = `SELECT COUNT(*) AS games, AVG(win::INT) AS win_rate
FROM match_participants
WHERE game_creation_at >= CURRENT_TIMESTAMP - INTERVAL 30 DAY
GROUP BY champion
ORDER BY win_rate DESC`;

function requiredPositiveInteger(
  name: string,
  value: string | undefined,
  fallback: number,
): number {
  const parsed = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
}

function databaseUrl(
  environment: Readonly<Record<string, string | undefined>>,
): string {
  const configured = environment["DATABASE_URL"];
  if (
    configured === undefined ||
    (!configured.startsWith("postgres://") &&
      !configured.startsWith("postgresql://"))
  ) {
    throw new Error(
      "Design-audit fixtures require DATABASE_URL to be a PostgreSQL URL",
    );
  }
  return configured;
}

/** Seed only the read models exercised by the local design-audit routes. */
export async function seedDesignAuditDatabase(
  backendCwd: string,
  environment: Readonly<Record<string, string | undefined>>,
): Promise<void> {
  if (environment["SCOUT_DESIGN_AUDIT_LOCAL_BOOT"] !== "true") {
    throw new Error(
      "Design-audit fixtures require SCOUT_DESIGN_AUDIT_LOCAL_BOOT=true",
    );
  }
  const configuredDatabaseUrl = databaseUrl(environment);
  if (new URL(configuredDatabaseUrl).pathname !== "/scout_design_audit") {
    throw new Error(
      "Design-audit fixtures require a dedicated design-audit database",
    );
  }
  for (const query of [STARTER_QUERY, EXPLORE_ANSWER_QUERY]) {
    compileScoutQl(query);
  }
  const guildId = DiscordGuildIdSchema.parse(
    Bun.env["SCOUT_DESIGN_AUDIT_GUILD_ID"] ?? DEFAULT_GUILD_ID,
  );
  const discordId = DiscordAccountIdSchema.parse(
    Bun.env["SCOUT_DESIGN_AUDIT_DISCORD_ID"] ?? DEFAULT_DISCORD_ID,
  );
  const channelId = DiscordChannelIdSchema.parse("1337623164146155594");
  const puuid = LeaguePuuidSchema.parse("d".repeat(78));
  const secondaryPuuid = LeaguePuuidSchema.parse("e".repeat(78));
  const region = RegionSchema.parse("AMERICA_NORTH");
  const playerAlias =
    Bun.env["SCOUT_DESIGN_AUDIT_PLAYER_ALIAS"] ?? DEFAULT_PLAYER_ALIAS;
  const playerId = PlayerIdSchema.parse(
    requiredPositiveInteger(
      "SCOUT_DESIGN_AUDIT_PLAYER_ID",
      Bun.env["SCOUT_DESIGN_AUDIT_PLAYER_ID"],
      DEFAULT_PLAYER_ID,
    ),
  );
  const competitionId = CompetitionIdSchema.parse(
    requiredPositiveInteger(
      "SCOUT_DESIGN_AUDIT_COMPETITION_ID",
      Bun.env["SCOUT_DESIGN_AUDIT_COMPETITION_ID"],
      DEFAULT_COMPETITION_ID,
    ),
  );
  const reportId = ReportIdSchema.parse(
    requiredPositiveInteger(
      "SCOUT_DESIGN_AUDIT_REPORT_ID",
      Bun.env["SCOUT_DESIGN_AUDIT_REPORT_ID"],
      DEFAULT_REPORT_ID,
    ),
  );
  const exploreConversationId =
    environment["SCOUT_DESIGN_AUDIT_EXPLORE_CONVERSATION_ID"] ??
    DESIGN_AUDIT_EXPLORE_CONVERSATION_ID;
  const exploreShareToken =
    environment["SCOUT_DESIGN_AUDIT_EXPLORE_SHARE_TOKEN"] ??
    DESIGN_AUDIT_EXPLORE_SHARE_TOKEN;
  const now = new Date("2026-01-01T00:00:00.000Z");
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: databaseUrl(environment) }),
  });
  // The audit owns this disposable fixture lake. Never inherit REPORT_LAKE_DIR,
  // which may point at a developer's normal working lake.
  const lakeDir = path.resolve(backendCwd, DEFAULT_DESIGN_AUDIT_LAKE_DIR);

  try {
    await prisma.user.upsert({
      where: { discordId },
      update: { discordUsername: "Design Audit User" },
      create: { discordId, discordUsername: "Design Audit User" },
    });

    await prisma.exploreConversation.deleteMany();
    await prisma.exploreConversation.upsert({
      where: { id: exploreConversationId },
      update: {
        userId: discordId,
        title: "Champion win rates",
        shareToken: exploreShareToken,
        sharedAt: now,
        currentLeafId: DESIGN_AUDIT_EXPLORE_ANSWER_ID,
        sharedLeafId: DESIGN_AUDIT_EXPLORE_ANSWER_ID,
      },
      create: {
        id: exploreConversationId,
        userId: discordId,
        title: "Champion win rates",
        shareToken: exploreShareToken,
        sharedAt: now,
        currentLeafId: DESIGN_AUDIT_EXPLORE_ANSWER_ID,
        sharedLeafId: DESIGN_AUDIT_EXPLORE_ANSWER_ID,
      },
    });
    await prisma.exploreMessage.upsert({
      where: { id: DESIGN_AUDIT_EXPLORE_QUESTION_ID },
      update: {
        conversationId: exploreConversationId,
        content: "Which champion wins most?",
      },
      create: {
        id: DESIGN_AUDIT_EXPLORE_QUESTION_ID,
        conversationId: exploreConversationId,
        role: "user",
        content: "Which champion wins most?",
      },
    });
    await prisma.exploreMessage.upsert({
      where: { id: DESIGN_AUDIT_EXPLORE_ANSWER_ID },
      update: {
        conversationId: exploreConversationId,
        content: "Jinx, over 42 games.",
        parentId: DESIGN_AUDIT_EXPLORE_QUESTION_ID,
        queryText: EXPLORE_ANSWER_QUERY,
      },
      create: {
        id: DESIGN_AUDIT_EXPLORE_ANSWER_ID,
        conversationId: exploreConversationId,
        parentId: DESIGN_AUDIT_EXPLORE_QUESTION_ID,
        role: "assistant",
        content: "Jinx, over 42 games.",
        queryText: EXPLORE_ANSWER_QUERY,
        caveats: JSON.stringify(["Small sample."]),
        followUps: JSON.stringify(["How about by patch?"]),
      },
    });

    await prisma.competitionParticipant.deleteMany({
      where: { competition: { serverId: guildId } },
    });
    await prisma.competitionSnapshot.deleteMany({
      where: { competition: { serverId: guildId } },
    });
    await prisma.competition.deleteMany({
      where: { serverId: guildId },
    });
    await prisma.report.deleteMany({
      where: { serverId: guildId },
    });
    await prisma.subscription.deleteMany({
      where: { serverId: guildId },
    });
    await prisma.account.deleteMany({
      where: { serverId: guildId },
    });
    await prisma.matchRankHistory.deleteMany({
      where: { puuid: { in: [puuid, secondaryPuuid] } },
    });
    await prisma.player.deleteMany({
      where: { serverId: guildId },
    });
    // The design audit's Compare route names its two players by id, so a
    // re-seed numbers them as the first seed did: from the highest id left.
    await prisma.$queryRaw`SELECT setval(pg_get_serial_sequence('"Player"', 'id'), COALESCE((SELECT MAX(id) FROM "Player"), 0) + 1, false)`;

    const player = await seedDesignAuditPlayerProfile({
      prisma,
      playerId,
      guildId,
      discordId,
      playerAlias,
      puuid,
      secondaryPuuid,
      region,
      now,
    });
    await seedDesignAuditClashHistory({ prisma, puuid, region });
    await seedDesignAuditStoryRank({ prisma, puuid, now });
    const friends = await seedDesignAuditChampionFriends({
      prisma,
      guildId,
      creatorDiscordId: discordId,
      region,
      now,
    });
    const champions = designAuditChampionGames({
      viewer: { playerId: player.id, alias: playerAlias, puuid, discordId },
      friends,
    });
    // Dated from the seed run, not `now` above: plays-with counts 90 days.
    const playerFriends = await seedDesignAuditFriends({
      prisma,
      guildId,
      discordId,
      region,
      main: { playerId: player.id, playerAlias, puuid },
      now: new Date(),
    });
    const { serverWeek, playerCompare } = await seedDesignAuditPageWeeks({
      prisma,
      guildId,
      main: { playerId: player.id, playerAlias, puuid },
    });

    await prisma.subscription.create({
      data: {
        playerId: player.id,
        channelId,
        serverId: guildId,
        creatorDiscordId: discordId,
        isMuted: false,
        createdTime: now,
        updatedTime: now,
      },
    });

    const competitionData = {
      serverId: guildId,
      ownerId: discordId,
      title: "Design Audit Competition",
      description: "A stable read-only competition fixture.",
      channelId,
      isCancelled: false,
      visibility: "OPEN" as const,
      criteriaType: "MOST_GAMES_PLAYED" as const,
      criteriaConfig: JSON.stringify({ queues: ["solo"] }),
      maxParticipants: 50,
      analysisTimezone: "UTC",
      startDate: now,
      endDate: new Date("2099-01-01T00:00:00.000Z"),
      creatorDiscordId: discordId,
      updatedTime: now,
    };
    await prisma.competition.upsert({
      where: { id: competitionId },
      update: competitionData,
      create: { ...competitionData, id: competitionId, createdTime: now },
    });

    await prisma.competitionParticipant.deleteMany({
      where: { competitionId },
    });
    await prisma.competitionParticipant.create({
      data: {
        competitionId,
        playerId: player.id,
        status: "JOINED",
        joinedAt: now,
      },
    });

    const reportData = {
      serverId: guildId,
      ownerId: discordId,
      channelId,
      title: "Design Audit Report",
      description: "A stable read-only report fixture.",
      queryText: STARTER_QUERY,
      isEnabled: true,
      isSystemManaged: false,
      cronExpression: "0 0 * * *",
      scheduleTimezone: "UTC",
      updatedTime: now,
    };
    await prisma.report.upsert({
      where: { id: reportId },
      update: reportData,
      create: { ...reportData, id: reportId, createdTime: now },
    });

    await resetTestLake(lakeDir);
    const review = designAuditMatchFixtures(player.id);
    const story = designAuditStoryGame({
      playerId: player.id,
      alias: playerAlias,
      puuid,
      discordId,
    });
    await writeTestLake(lakeDir, {
      serverId: guildId,
      timelineFrames: [
        ...review.timelineFrames,
        ...champions.timelineFrames,
        ...story.timelineFrames,
      ],
      timelineEvents: [...review.timelineEvents, ...story.timelineEvents],
      timelineCoverage: [...review.timelineCoverage, ...story.timelineCoverage],
      timelineEventParticipants: [
        ...review.timelineEventParticipants,
        ...story.timelineEventParticipants,
      ],
      matchFacts: [
        ...champions.tracked,
        ...playerFriends.matchFacts,
        ...serverWeek.matchFacts,
        ...playerCompare.matchFacts,
        ...story.matchFacts,
        ...designAuditHistoryFixtures({
          playerId: player.id,
          playerAlias,
          puuid,
          discordId,
        }),
        {
          playerId: player.id,
          playerAlias,
          discordId,
          matchId: RiotMatchIdSchema.parse("NA1_9200000001"),
          puuid,
          queue: "solo",
          win: true,
          surrendered: false,
          kills: 8,
          deaths: 2,
          assists: 10,
          championId: 222,
          championName: "Jinx",
          gameCreationAt: new Date("2026-01-01T12:00:00.000Z"),
        },
        {
          playerId: player.id,
          playerAlias,
          discordId,
          matchId: RiotMatchIdSchema.parse("NA1_9200000002"),
          puuid: secondaryPuuid,
          queue: "flex",
          win: true,
          surrendered: false,
          kills: 6,
          deaths: 3,
          assists: 14,
          championId: 40,
          championName: "Janna",
          gameCreationAt: new Date("2025-12-30T18:00:00.000Z"),
          gameDurationSeconds: 600,
        },
        {
          playerId: player.id,
          playerAlias,
          discordId,
          matchId: RiotMatchIdSchema.parse("NA1_9200000003"),
          puuid,
          queue: "solo",
          win: false,
          surrendered: false,
          kills: 4,
          deaths: 7,
          assists: 8,
          championId: 222,
          championName: "Jinx",
          gameCreationAt: new Date("2025-12-29T20:00:00.000Z"),
        },
        {
          playerId: player.id,
          playerAlias,
          discordId,
          matchId: RiotMatchIdSchema.parse("NA1_9200000004"),
          puuid: secondaryPuuid,
          queue: "flex",
          win: false,
          surrendered: false,
          kills: 2,
          deaths: 5,
          assists: 16,
          championId: 40,
          championName: "Janna",
          gameCreationAt: new Date("2025-12-28T21:00:00.000Z"),
        },
      ],
      untrackedMatchFacts: [
        ...champions.untracked,
        ...playerFriends.untrackedMatchFacts,
        ...playerCompare.untrackedMatchFacts,
        ...story.untrackedMatchFacts,
        ...review.extra,
        {
          playerId: 901,
          playerAlias: "Teammate One",
          matchId: RiotMatchIdSchema.parse("NA1_9200000001"),
          puuid: LeaguePuuidSchema.parse("f".repeat(78)),
          queue: "solo",
          win: false,
          surrendered: false,
          kills: 20,
          deaths: 4,
          assists: 6,
          teamId: 200,
          gameCreationAt: new Date("2026-01-01T12:00:00.000Z"),
        },
        {
          playerId: 902,
          playerAlias: "Teammate Two",
          matchId: RiotMatchIdSchema.parse("NA1_9200000002"),
          puuid: LeaguePuuidSchema.parse("g".repeat(78)),
          queue: "flex",
          win: false,
          surrendered: false,
          kills: 24,
          deaths: 5,
          assists: 9,
          teamId: 200,
          gameCreationAt: new Date("2025-12-30T18:00:00.000Z"),
          gameDurationSeconds: 600,
        },
        {
          playerId: 903,
          playerAlias: "Teammate Three",
          matchId: RiotMatchIdSchema.parse("NA1_9200000003"),
          puuid: LeaguePuuidSchema.parse("h".repeat(78)),
          queue: "solo",
          win: true,
          surrendered: false,
          kills: 18,
          deaths: 8,
          assists: 5,
          teamId: 200,
          gameCreationAt: new Date("2025-12-29T20:00:00.000Z"),
        },
        {
          playerId: 904,
          playerAlias: "Teammate Four",
          matchId: RiotMatchIdSchema.parse("NA1_9200000004"),
          puuid: LeaguePuuidSchema.parse("i".repeat(78)),
          queue: "flex",
          win: true,
          surrendered: false,
          kills: 22,
          deaths: 6,
          assists: 7,
          teamId: 200,
          gameCreationAt: new Date("2025-12-28T21:00:00.000Z"),
        },
      ],
    });

    // A game in progress for the Live game pages, dated from this run.
    const liveFriend = friends.find((friend) => friend.alias === "Quillon");
    if (liveFriend === undefined) {
      throw new Error("The live-game fixture needs the Quillon audit friend");
    }
    await seedDesignAuditLiveGame({
      prisma,
      friendPuuid: liveFriend.puuid,
      now: new Date(),
    });

    // Lane results block: derive `lane_results` as a rebuild at the current
    // schema would, so the matchup page and Player "Lately" line have data.
    await deriveTestLaneResults(lakeDir);
  } finally {
    await prisma.$disconnect();
  }
}
