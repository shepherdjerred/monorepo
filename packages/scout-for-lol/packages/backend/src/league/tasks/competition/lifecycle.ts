import type { CompetitionWithCriteria } from "@scout-for-lol/data/index.ts";
import { parseCompetition } from "@scout-for-lol/data/index.ts";
import {
  unscopedPrisma,
  type UnscopedPrismaClient,
} from "#src/database/tenancy/unscoped.ts";
import { competitionWithSeasonInclude } from "#src/database/competition/include.ts";
import { createSnapshotsForAllParticipants } from "#src/league/competition/snapshots.ts";
import { calculateStandings } from "#src/league/competition/leaderboard.ts";
import { cachedStandings } from "#src/league/competition/leaderboard-types.ts";
import { finalLeaderboardMessage } from "#src/league/tasks/competition/final-leaderboard-message.ts";
import * as Sentry from "@sentry/bun";
import { createLogger } from "#src/logger.ts";
import type { RankLookup } from "#src/league/competition/current-ranks.ts";
import { saveCachedLeaderboard } from "#src/storage/s3-leaderboard.ts";
import {
  climbsStoppedByReset,
  type ClimbStoppedByReset,
  settleClimbStarts,
} from "#src/league/tasks/competition/climb-resets.ts";
import { queueCompetitionLifecycle } from "#src/league/tasks/competition/durable-announcements.ts";

const logger = createLogger("competition-lifecycle");

type LifecycleDependencies = {
  lookUp?: RankLookup;
  saveStandings?: typeof saveCachedLeaderboard;
};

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
  prismaClient: UnscopedPrismaClient,
  now: Date,
  dependencies: LifecycleDependencies = {},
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
        {
          competitionId: competition.id,
          snapshotType: "START",
          criteria: competition.criteria,
        },
        dependencies.lookUp,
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

type EndingCompetition = {
  competition: CompetitionWithCriteria;
  reset?: ClimbStoppedByReset["reset"];
};

/**
 * Handle competitions that need to end
 * Finds ACTIVE competitions where endDate <= now, and climbs a yearly rank reset
 * has ended before that, and creates END snapshots.
 *
 * Filters at the DB level, joining to the `Season` row for season-based comps.
 */
export async function handleCompetitionEnds(
  prismaClient: UnscopedPrismaClient,
  now: Date,
  dependencies: LifecycleDependencies = {},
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

  // A climb that is past its planned end too was still ended by the reset.
  const stopped = await climbsStoppedByReset(prismaClient, now);
  const stoppedIds = new Set(stopped.map(({ competition }) => competition.id));
  const competitionsToEnd: EndingCompetition[] = [
    ...stopped,
    ...rows
      .map((item) => ({ competition: parseCompetition(item) }))
      .filter(({ competition }) => !stoppedIds.has(competition.id)),
  ];

  if (competitionsToEnd.length === 0) {
    logger.info("[CompetitionLifecycle] No competitions to end");
    return;
  }

  logger.info(
    `[CompetitionLifecycle] Found ${competitionsToEnd.length.toString()} competition(s) to end`,
  );

  // Process each competition (already parsed with dates populated)
  for (const { competition, reset } of competitionsToEnd) {
    try {
      logger.info(
        `[CompetitionLifecycle] Ending competition ${competition.id.toString()}: ${competition.title}`,
      );

      // Create END snapshots for all participants
      await createSnapshotsForAllParticipants(
        prismaClient,
        {
          competitionId: competition.id,
          snapshotType: "END",
          criteria: competition.criteria,
        },
        dependencies.lookUp,
      );

      // Calculate and queue final leaderboard. A climb a reset stopped is over
      // as of its last server's close, whatever end was planned.
      const standings = await calculateStandings(
        prismaClient,
        reset === undefined
          ? competition
          : { ...competition, endDate: reset.closesBy },
        dependencies.lookUp,
      );
      // What anything asking about the finished competition reads from now on.
      await (dependencies.saveStandings ?? saveCachedLeaderboard)(
        cachedStandings(competition.id, standings, now),
      );
      await queueCompetitionLifecycle(prismaClient, {
        competition,
        phase: "end",
        message: finalLeaderboardMessage(
          competition,
          standings,
          reset?.resetDay,
        ),
        now,
        endedEarlyAt: reset?.closesBy,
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
  logger.info("[CompetitionLifecycle] Running lifecycle check");

  const now = new Date();

  try {
    // Handle competitions that need to start
    await handleCompetitionStarts(unscopedPrisma, now);

    // Climbs whose starting ranks a rank reset left open
    await settleClimbStarts(unscopedPrisma, now);

    // Handle competitions that need to end
    await handleCompetitionEnds(unscopedPrisma, now);

    logger.info("[CompetitionLifecycle] ✅ Lifecycle check complete");
  } catch (error) {
    logger.error("[CompetitionLifecycle] ❌ Lifecycle check failed:", error);
    throw error; // Re-throw so cron job can track failures
  }
}
