import type { CompetitionWithCriteria } from "@scout-for-lol/data/index.ts";
import { prisma } from "#src/database/index.ts";
import { calculateStandings } from "#src/league/competition/leaderboard.ts";
import { generateLeaderboardEmbed } from "#src/discord/embeds/competition.ts";
import { cacheLeaderboardArtifacts } from "#src/league/competition/refresh.ts";
import { createSnapshot } from "#src/league/competition/snapshots.ts";
import { getSnapshot } from "#src/league/competition/snapshot-store.ts";
import { getParticipants } from "#src/database/competition/participants.ts";
import { createLogger } from "#src/logger.ts";
import { freezeAnnouncementArtifact } from "#src/temporal/notification/product/artifacts.ts";

/** Rendering failures leave the occurrence due; frozen artifacts must be usable. */
export async function prepareDurableCompetitionUpdate(
  competition: CompetitionWithCriteria,
  calculatedAt: Date,
) {
  await backfillStartSnapshots(competition);
  const standings = await calculateStandings(prisma, competition);
  const { rendered } = await cacheLeaderboardArtifacts({
    competition,
    standings,
    calculatedAt,
    requireCache: true,
  });
  const artifacts =
    rendered === null
      ? []
      : [
          await freezeAnnouncementArtifact(
            rendered.data,
            `competition-${competition.id.toString()}-${rendered.chartType === "bar" ? "standings" : "trend"}.png`,
          ),
        ];
  return {
    message: {
      content: `📊 **Daily Leaderboard Update** - ${competition.title}`,
      embeds: [generateLeaderboardEmbed(competition, standings)],
    },
    artifacts,
  };
}

const logger = createLogger("competition-daily-update");

// ============================================================================
// Backfill START Snapshots for MOST_RANK_CLIMB
// ============================================================================

/**
 * For MOST_RANK_CLIMB competitions, create START snapshots for participants who:
 * - Don't have a START snapshot yet (were unranked when competition started)
 * - Now have rank data (completed placement matches)
 *
 * This allows players who join ranked after the competition starts to still participate.
 * Their "start" is when they first got placed in ranked.
 */
async function backfillStartSnapshots(
  competition: CompetitionWithCriteria,
): Promise<void> {
  // Only relevant for MOST_RANK_CLIMB competitions
  if (competition.criteria.type !== "MOST_RANK_CLIMB") {
    return;
  }

  logger.info(
    `[DailyLeaderboard] Checking for START snapshot backfill opportunities in competition ${competition.id.toString()}`,
  );

  // Get all JOINED participants
  const participants = await getParticipants(
    prisma,
    competition.id,
    "JOINED",
    true,
  );

  // Check each participant for missing START snapshot
  for (const participant of participants) {
    try {
      // Check if START snapshot exists
      const existingSnapshot = await getSnapshot(prisma, {
        competitionId: competition.id,
        playerId: participant.playerId,
        snapshotType: "START",
        criteria: competition.criteria,
      });

      // If snapshot exists, skip this participant
      if (existingSnapshot) {
        continue;
      }

      // No START snapshot - try to create one
      // createSnapshot will check if player is now ranked and create the snapshot
      // If player is still unranked, createSnapshot will skip it (return early)
      logger.info(
        `[DailyLeaderboard] Attempting to create START snapshot for player ${participant.playerId.toString()} who was previously unranked`,
      );

      await createSnapshot(prisma, {
        competitionId: competition.id,
        playerId: participant.playerId,
        serverId: competition.serverId,
        snapshotType: "START",
        criteria: competition.criteria,
      });

      logger.info(
        `[DailyLeaderboard] ✅ Created START snapshot for player ${participant.playerId.toString()}`,
      );
    } catch (error) {
      // Log but don't fail the entire update
      logger.warn(
        `[DailyLeaderboard] ⚠️  Failed to backfill START snapshot for player ${participant.playerId.toString()}:`,
        error,
      );
    }
  }
}
