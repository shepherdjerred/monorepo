import type {
  CompetitionId,
  PlayerId,
  DiscordAccountId,
  DiscordChannelId,
  DiscordGuildId,
} from "@scout-for-lol/data";
import type { PrismaClient } from "#generated/prisma/client/index.js";

/**
 * The audit player's subscription, and the open competition they have joined:
 * the read-only records the server, competition and subscription pages show.
 */
export async function seedDesignAuditCompetition(input: {
  prisma: PrismaClient;
  playerId: PlayerId;
  guildId: DiscordGuildId;
  channelId: DiscordChannelId;
  discordId: DiscordAccountId;
  competitionId: CompetitionId;
  now: Date;
}) {
  const { prisma, playerId, guildId, channelId, discordId, now } = input;
  const { competitionId } = input;
  await prisma.subscription.create({
    data: {
      playerId,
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
      playerId,
      status: "JOINED",
      joinedAt: now,
    },
  });
}
