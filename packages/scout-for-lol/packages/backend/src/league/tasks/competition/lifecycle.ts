import type { CompetitionWithCriteria } from "@scout-for-lol/data/index.ts";
import { parseCompetition } from "@scout-for-lol/data/index.ts";
import { prisma } from "#src/database/index.ts";
import { competitionWithSeasonInclude } from "#src/database/competition/include.ts";
import { createSnapshotsForAllParticipants } from "#src/league/competition/snapshots.ts";
import { calculateLeaderboard } from "#src/league/competition/leaderboard.ts";
import type { RankedLeaderboardEntry } from "#src/league/competition/leaderboard-types.ts";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import { z } from "zod";
import * as Sentry from "@sentry/bun";
import { createLogger } from "#src/logger.ts";
import { queueCompetitionLifecycle } from "#src/league/tasks/competition/durable-announcements.ts";

const logger = createLogger("competition-lifecycle");

// ============================================================================
// Discord Notifications
// ============================================================================

/**
 * Post "competition started" notification to the competition's channel
 */
function competitionStartedMessage(
  competition: CompetitionWithCriteria,
): string {
  return `🎯 **Competition Started!**

**${competition.title}**
${competition.description}

The competition has officially begun! All participants' starting stats have been captured.

Ask a server admin to add you if you are not in yet — Scout has no
self-service join.

Good luck! 🍀`;
}

/**
 * Format a leaderboard entry for display
 */
function formatLeaderboardEntry(entry: RankedLeaderboardEntry): string {
  let rankEmoji: string;
  switch (entry.rank) {
    case 1:
      rankEmoji = "🥇";
      break;
    case 2:
      rankEmoji = "🥈";
      break;
    case 3:
      rankEmoji = "🥉";
      break;
    default:
      rankEmoji = `${entry.rank.toString()}.`;
      break;
  }

  let scoreDisplay: string;

  const NumberScoreSchema = z.number();
  const RankScoreSchema = z.object({
    tier: z.string(),
    division: z.number(),
    lp: z.number(),
  });
  const ScoreSchema = z.union([NumberScoreSchema, RankScoreSchema]);

  const scoreValidation = ScoreSchema.safeParse(entry.score);

  if (!scoreValidation.success) {
    throw new Error(
      `Invalid score type in leaderboard entry: ${JSON.stringify(entry.score)}`,
    );
  }

  const numberScoreResult = NumberScoreSchema.safeParse(scoreValidation.data);
  if (numberScoreResult.success) {
    scoreDisplay = numberScoreResult.data.toString();
  } else {
    // It's a Rank object
    const rankScore = RankScoreSchema.parse(scoreValidation.data);
    scoreDisplay = `${rankScore.tier} ${rankScore.division.toString()} ${rankScore.lp.toString()} LP`;
  }

  const playerName =
    entry.metadata?.["participantStatus"] === "LEFT"
      ? `${entry.playerName} (left)`
      : entry.playerName;

  return `${rankEmoji} **${playerName}** - ${scoreDisplay}`;
}

/**
 * Post final leaderboard to the competition's channel
 */
function finalLeaderboardMessage(
  competition: CompetitionWithCriteria,
  leaderboard: RankedLeaderboardEntry[],
): string {
  // Take top 10 entries
  const topEntries = leaderboard.slice(0, 10);

  let message = `🏆 **Competition Ended!**

**${competition.title}**

**Final Leaderboard:**
`;

  if (topEntries.length === 0) {
    message += "\nNo participants completed the competition.";
  } else {
    message +=
      "\n" +
      topEntries.map((entry) => formatLeaderboardEntry(entry)).join("\n");

    if (leaderboard.length > 10) {
      message += `\n\n_...and ${(leaderboard.length - 10).toString()} more participants_`;
    }
  }

  message += `\n\nThank you for participating! 🎉`;
  return message;
}

// ============================================================================
// Competition State Transitions
// ============================================================================

/**
 * Handle competitions that need to start
 * Finds DRAFT competitions where startDate <= now and creates START snapshots.
 *
 * Filters at the DB level, joining to the `Season` row for season-based comps.
 */
export async function handleCompetitionStarts(
  prismaClient: ExtendedPrismaClient,
  now: Date,
): Promise<void> {
  logger.info("[CompetitionLifecycle] Checking for competitions to start...");

  const rows = await prismaClient.competition.findMany({
    where: {
      isCancelled: false,
      startProcessedAt: null,
      OR: [
        { startDate: { lte: now } },
        { season: { is: { startDate: { lte: now } } } },
      ],
    },
    include: competitionWithSeasonInclude,
  });

  const competitionsToStart = rows.map((item) => parseCompetition(item));

  if (competitionsToStart.length === 0) {
    logger.info("[CompetitionLifecycle] No competitions to start");
    return;
  }

  logger.info(
    `[CompetitionLifecycle] Found ${competitionsToStart.length.toString()} competition(s) to start`,
  );

  // Process each competition (already parsed with dates populated)
  for (const competition of competitionsToStart) {
    try {
      logger.info(
        `[CompetitionLifecycle] Starting competition ${competition.id.toString()}: ${competition.title}`,
      );

      // Create START snapshots for all participants
      await createSnapshotsForAllParticipants(
        prismaClient,
        competition.id,
        "START",
        competition.criteria,
      );

      await queueCompetitionLifecycle(prismaClient, {
        competition,
        phase: "start",
        message: competitionStartedMessage(competition),
        now,
      });

      logger.info(
        `[CompetitionLifecycle] ✅ Competition ${competition.id.toString()} started successfully`,
      );
    } catch (error) {
      logger.error(
        `[CompetitionLifecycle] ❌ Error starting competition ${competition.id.toString()}:`,
        error,
      );
      Sentry.captureException(error, {
        tags: {
          source: "lifecycle-start-competition",
          competitionId: competition.id.toString(),
        },
      });
      // Continue with other competitions
    }
  }
}

/**
 * Handle competitions that need to end
 * Finds ACTIVE competitions where endDate <= now and creates END snapshots.
 *
 * Filters at the DB level, joining to the `Season` row for season-based comps.
 */
export async function handleCompetitionEnds(
  prismaClient: ExtendedPrismaClient,
  now: Date,
): Promise<void> {
  logger.info("[CompetitionLifecycle] Checking for competitions to end...");

  const rows = await prismaClient.competition.findMany({
    where: {
      isCancelled: false,
      startProcessedAt: { not: null },
      endProcessedAt: null,
      OR: [
        { endDate: { lte: now } },
        { season: { is: { endDate: { lte: now } } } },
      ],
    },
    include: competitionWithSeasonInclude,
  });

  const competitionsToEnd = rows.map((item) => parseCompetition(item));

  if (competitionsToEnd.length === 0) {
    logger.info("[CompetitionLifecycle] No competitions to end");
    return;
  }

  logger.info(
    `[CompetitionLifecycle] Found ${competitionsToEnd.length.toString()} competition(s) to end`,
  );

  // Process each competition (already parsed with dates populated)
  for (const competition of competitionsToEnd) {
    try {
      logger.info(
        `[CompetitionLifecycle] Ending competition ${competition.id.toString()}: ${competition.title}`,
      );

      // Create END snapshots for all participants
      await createSnapshotsForAllParticipants(
        prismaClient,
        competition.id,
        "END",
        competition.criteria,
      );

      // Calculate and queue final leaderboard
      const leaderboard = await calculateLeaderboard(prismaClient, competition);
      await queueCompetitionLifecycle(prismaClient, {
        competition,
        phase: "end",
        message: finalLeaderboardMessage(competition, leaderboard),
        now,
      });

      logger.info(
        `[CompetitionLifecycle] ✅ Competition ${competition.id.toString()} ended successfully`,
      );
    } catch (error) {
      logger.error(
        `[CompetitionLifecycle] ❌ Error ending competition ${competition.id.toString()}:`,
        error,
      );
      Sentry.captureException(error, {
        tags: {
          source: "lifecycle-end-competition",
          competitionId: competition.id.toString(),
        },
      });
      // Continue with other competitions
    }
  }
}

// ============================================================================
// Main Lifecycle Check
// ============================================================================

/**
 * Run lifecycle check for all competitions
 * This function is called by the cron job
 */
export async function runLifecycleCheck(): Promise<void> {
  // Deploy-time escape hatch: when running the Season backfill we want the
  // cron paused so it doesn't fire retroactive end notifications between
  // the FK migration and the backfill script. Set
  // `DISABLE_COMPETITION_LIFECYCLE_CRON=1` in the env for the bot process
  // during that window.
  if (Bun.env["DISABLE_COMPETITION_LIFECYCLE_CRON"] === "1") {
    logger.info(
      "[CompetitionLifecycle] Skipping run — DISABLE_COMPETITION_LIFECYCLE_CRON=1",
    );
    return;
  }

  logger.info("[CompetitionLifecycle] Running lifecycle check");

  const now = new Date();

  try {
    // Handle competitions that need to start
    await handleCompetitionStarts(prisma, now);

    // Handle competitions that need to end
    await handleCompetitionEnds(prisma, now);

    logger.info("[CompetitionLifecycle] ✅ Lifecycle check complete");
  } catch (error) {
    logger.error("[CompetitionLifecycle] ❌ Lifecycle check failed:", error);
    throw error; // Re-throw so cron job can track failures
  }
}
