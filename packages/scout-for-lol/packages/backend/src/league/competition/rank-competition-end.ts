import {
  type CompetitionId,
  type DiscordGuildId,
  type HighestRankCriteria,
  type MostRankClimbCriteria,
  parseCompetition,
  type PlayerId,
} from "@scout-for-lol/data/index.ts";
import { competitionWithSeasonInclude } from "#src/database/competition/include.ts";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import {
  climbRegions,
  closedTooLongAgo,
} from "#src/league/competition/climb/climb-ranks.ts";
import {
  getStoredSnapshot,
  isRiotsAnswer,
} from "#src/league/competition/snapshot-store.ts";

/** A rank competition's dates, and every server it has someone on. */
export async function rankCompetitionOf(
  prisma: ExtendedPrismaClient,
  id: CompetitionId,
  serverId: DiscordGuildId,
) {
  const { participants, ...row } = await prisma.competition.findUniqueOrThrow({
    where: { id, serverId },
    include: {
      ...competitionWithSeasonInclude,
      participants: {
        where: { joinedAt: { not: null } },
        include: { player: { include: { accounts: true } } },
      },
    },
  });
  const { startDate, endDate } = parseCompetition(row);
  if (startDate === null || endDate === null) {
    throw new Error(`Competition ${id.toString()} has no resolved dates`);
  }
  return {
    startDate,
    endDate,
    regions: climbRegions(participants.map(({ player }) => player)),
  };
}

/**
 * Whether a player already has the rank Riot gave for them when a competition
 * ended. Another player may hold the ending back for up to an hour, and by then
 * Riot's answer for this one counts games from after the end, or no longer
 * counts at all.
 */
export async function hasClosingAnswer(
  prisma: ExtendedPrismaClient,
  query: {
    competitionId: CompetitionId;
    playerId: PlayerId;
    criteria: HighestRankCriteria | MostRankClimbCriteria;
  },
  serverId: DiscordGuildId,
): Promise<boolean> {
  const stored = await getStoredSnapshot(prisma, {
    ...query,
    snapshotType: "END",
  });
  if (stored === null || !isRiotsAnswer(stored, query.criteria.queues)) {
    return false;
  }
  const { endDate } = await rankCompetitionOf(
    prisma,
    query.competitionId,
    serverId,
  );
  return (
    stored.takenAt >= endDate && !closedTooLongAgo(endDate, stored.takenAt)
  );
}
