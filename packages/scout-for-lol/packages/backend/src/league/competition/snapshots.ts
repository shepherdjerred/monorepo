import { rankedClosedUntil } from "@scout-for-lol/data/rank-resets/next-rank-reset.ts";
import type { RankSnapshotData } from "@scout-for-lol/data/model/competitions/rank-snapshot.ts";
import {
  type CompetitionCriteria,
  type CompetitionId,
  type DiscordGuildId,
  getSnapshotSchemaForCriteria,
  type MostRankClimbCriteria,
  parseCompetition,
  type PlayerId,
  type SnapshotType,
  rankForQueue,
} from "@scout-for-lol/data/index.ts";
import { competitionWithSeasonInclude } from "#src/database/competition/include.ts";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import {
  climbEndRanks,
  climbIsOver,
  climbRegions,
  type ClimbPlayer,
} from "#src/league/competition/climb/climb-ranks.ts";
import {
  lookUpCurrentRanks,
  type RankLookup,
} from "#src/league/competition/current-ranks.ts";
import {
  climbSnapshotData,
  getStoredSnapshot,
  snapshotRanksAt,
} from "#src/league/competition/snapshot-store.ts";
import { createLogger } from "#src/logger.ts";

const logger = createLogger("competition-snapshots");

// ============================================================================
// Snapshot Creation
// ============================================================================

/**
 * A climb's starting ranks. While Riot is changing the player's server over the
 * answer is kept even when it is empty: it is taken again once ranked opens
 * (`climb-resets.ts`), and the empty one says that is still to do.
 */
async function climbStartData(
  criteria: MostRankClimbCriteria,
  player: ClimbPlayer,
  lookUp: RankLookup,
): Promise<RankSnapshotData | "unranked" | "unanswered"> {
  const current = await lookUp(player);
  const account = current.byAccount[0];
  if (
    account !== undefined &&
    criteria.queues.some(
      (queue) => rankForQueue(account.ranks, queue) !== undefined,
    )
  ) {
    return { ...account.ranks, puuid: account.puuid };
  }
  const now = new Date();
  if (
    player.accounts.some(
      ({ region }) => rankedClosedUntil(region, now) !== null,
    )
  ) {
    return {};
  }
  return current.complete ? "unranked" : "unanswered";
}

/** A climb's dates, and every server it has someone on. */
async function climbOf(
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

/** A climb's closing ranks, or nothing for a player who never had a start. */
async function climbEndData(
  prisma: ExtendedPrismaClient,
  input: {
    competitionId: CompetitionId;
    criteria: MostRankClimbCriteria;
    player: ClimbPlayer;
    endDate: Date;
    lookUp: RankLookup;
  },
): Promise<RankSnapshotData> {
  const { competitionId, criteria, player, endDate, lookUp } = input;
  const stored = await getStoredSnapshot(prisma, {
    competitionId,
    playerId: player.id,
    snapshotType: "START",
    criteria,
  });
  const start = stored === null ? undefined : snapshotRanksAt(stored);
  if (start === undefined) return {};
  const end = await climbEndRanks({
    prisma,
    criteria,
    player,
    start,
    endDate,
    now: new Date(),
    lookUp,
  });
  return end === undefined ? {} : climbSnapshotData(end);
}

/**
 * Create a snapshot for a player in a competition
 *
 * @param prisma Prisma client instance
 * @param competitionId Competition ID
 * @param playerId Player ID
 * @param snapshotType Type of snapshot (START or END)
 * @param criteria Competition criteria (determines what data to capture)
 * @throws Error if player not found or data fetching fails
 *
 * This function is idempotent - calling it multiple times with the same
 * parameters will update the existing snapshot instead of creating duplicates
 */
export async function createSnapshot(
  prisma: ExtendedPrismaClient,
  params: {
    competitionId: CompetitionId;
    playerId: PlayerId;
    serverId: DiscordGuildId;
    snapshotType: SnapshotType;
    criteria: CompetitionCriteria;
  },
  lookUp: RankLookup = lookUpCurrentRanks,
): Promise<void> {
  const { competitionId, playerId, serverId, snapshotType, criteria } = params;
  logger.info(
    `[Snapshots] Creating ${snapshotType} snapshot for competition ${competitionId.toString()}, player ${playerId.toString()}`,
  );

  // Get player with accounts (include preserves branded types from Prisma)
  const playerData = await prisma.player.findUnique({
    where: { id: playerId, serverId },
    include: { accounts: true },
  });

  if (!playerData) {
    throw new Error(`Player ${playerId.toString()} not found`);
  }

  if (playerData.accounts.length === 0) {
    throw new Error(`Player ${playerId.toString()} has no accounts`);
  }

  // Some criteria (MOST_GAMES_PLAYED, MOST_WINS_*, etc.) don't use snapshots
  if (criteria.type !== "HIGHEST_RANK" && criteria.type !== "MOST_RANK_CLIMB") {
    logger.info(
      `[Snapshots] No snapshot needed for ${criteria.type} criteria - skipping`,
    );
    return;
  }

  // An unranked player is stored as an empty object
  let snapshotToStore: RankSnapshotData;
  if (criteria.type === "HIGHEST_RANK") {
    const { byAccount } = await lookUp(playerData);
    snapshotToStore = byAccount[0]?.ranks ?? {};
  } else if (snapshotType === "END") {
    const { endDate } = await climbOf(prisma, competitionId, serverId);
    snapshotToStore = await climbEndData(prisma, {
      competitionId,
      criteria,
      player: playerData,
      endDate,
      lookUp,
    });
  } else {
    const climb = await climbOf(prisma, competitionId, serverId);
    if (climbIsOver(climb, playerData, new Date())) return;
    const start = await climbStartData(criteria, playerData, lookUp);
    if (start === "unranked" || start === "unanswered") {
      // They get a starting rank once they are placed. Keep one that is there
      // unless Riot has said it no longer stands.
      logger.info(
        `[Snapshots] No START snapshot for ${start} player ${playerId.toString()} in MOST_RANK_CLIMB competition`,
      );
      if (start === "unranked") {
        await prisma.competitionSnapshot.deleteMany({
          where: { competitionId, playerId, snapshotType },
        });
      }
      return;
    }
    snapshotToStore = start;
  }

  logger.info(
    `[Snapshots] Extracted rank data for player ${playerId.toString()}:`,
    JSON.stringify(snapshotToStore),
  );

  // Get the appropriate schema for validation
  const schema = getSnapshotSchemaForCriteria(criteria);

  // Validate the rank data for this specific player
  const validated = schema.parse(snapshotToStore);

  // Upsert the snapshot (for idempotency)
  await prisma.competitionSnapshot.upsert({
    where: {
      competitionId_playerId_snapshotType: {
        competitionId,
        playerId,
        snapshotType,
      },
    },
    update: {
      snapshotData: JSON.stringify(validated),
      snapshotTime: new Date(),
    },
    create: {
      competitionId,
      playerId,
      snapshotType,
      snapshotData: JSON.stringify(validated),
      snapshotTime: new Date(),
    },
  });

  logger.info(
    `[Snapshots] ✅ Created ${snapshotType} snapshot for player ${playerId.toString()}`,
  );
}

// ============================================================================
// Snapshot Retrieval
// ============================================================================

// ============================================================================
// Bulk Operations
// ============================================================================

/**
 * Create snapshots for every player who has ever joined a competition
 *
 * @param prisma Prisma client instance
 * @param input Which competition, which snapshot, and the criteria that
 *   determine what data to capture
 *
 * This function processes participants in parallel for efficiency.
 * Individual failures are logged but don't stop the entire process.
 */
export async function createSnapshotsForAllParticipants(
  prisma: ExtendedPrismaClient,
  input: {
    competitionId: CompetitionId;
    snapshotType: SnapshotType;
    criteria: CompetitionCriteria;
  },
  lookUp: RankLookup = lookUpCurrentRanks,
): Promise<void> {
  const { competitionId, snapshotType, criteria } = input;
  logger.info(
    `[Snapshots] Creating ${snapshotType} snapshots for competition ${competitionId.toString()}`,
  );

  const participants = await prisma.competitionParticipant.findMany({
    where: {
      competitionId,
      joinedAt: { not: null },
    },
    include: { player: true },
    orderBy: { joinedAt: "asc" },
  });

  logger.info(
    `[Snapshots] Found ${participants.length.toString()} participants`,
  );

  // Create snapshots in parallel
  const results = await Promise.allSettled(
    participants.map((participant) =>
      createSnapshot(
        prisma,
        {
          competitionId,
          playerId: participant.playerId,
          serverId: participant.player.serverId,
          snapshotType,
          criteria,
        },
        lookUp,
      ),
    ),
  );

  // Log results
  const successful = results.filter((r) => r.status === "fulfilled").length;
  const failed = results.filter((r) => r.status === "rejected").length;

  logger.info(`[Snapshots] ✅ Created ${successful.toString()} snapshots`);
  if (failed > 0) {
    logger.warn(
      `[Snapshots] ⚠️  Failed to create ${failed.toString()} snapshots`,
    );

    // Log individual failures
    results.forEach((result, index) => {
      if (result.status === "rejected") {
        const participant = participants[index];
        if (participant) {
          logger.error(
            `[Snapshots] Failed snapshot for player ${participant.playerId.toString()}: ${String(result.reason)}`,
          );
        }
      }
    });
    throw new Error(`Failed to create ${failed.toString()} snapshots`);
  }
}
