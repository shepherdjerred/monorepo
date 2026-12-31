import { rankedClosedUntil } from "@scout-for-lol/data/rank-resets/next-rank-reset.ts";
import type { RankSnapshotData } from "@scout-for-lol/data/model/competitions/rank-snapshot.ts";
import {
  type CompetitionCriteria,
  type CompetitionId,
  type DiscordGuildId,
  getSnapshotSchemaForCriteria,
  type HighestRankCriteria,
  type MostRankClimbCriteria,
  parseCompetition,
  type PlayerId,
  type Region,
  type SnapshotType,
  rankForQueue,
} from "@scout-for-lol/data/index.ts";
import { competitionWithSeasonInclude } from "#src/database/competition/include.ts";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import {
  climbEndRanks,
  climbIsOver,
  climbRegions,
  closedTooLongAgo,
  startIsFromNextLadder,
  stillOnOldLadder,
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
import { getHighestRankForPuuidsInWindow } from "#src/league/model/rank-history.ts";
import type { RanksAt } from "#src/league/competition/processors/types.ts";
import { createLogger } from "#src/logger.ts";

const logger = createLogger("competition-snapshots");

// ============================================================================
// Snapshot Creation
// ============================================================================

/**
 * What to do with a player's starting rank: store this one, keep whatever is
 * there, or remove it because Riot says it no longer stands.
 *
 * While Riot is changing the player's server over the answer is stored even when
 * it is empty: it is taken again once ranked opens (`climb-resets.ts`), and the
 * empty one says that is still to do.
 */
async function climbStartData(
  prisma: ExtendedPrismaClient,
  input: ClimbSnapshotInput,
): Promise<RankSnapshotData | "keep" | "remove"> {
  const { competitionId, criteria, player, climb, lookUp } = input;
  const now = new Date();
  if (now >= climb.endDate || climbIsOver(climb, player, now)) return "keep";
  const current = await lookUp(player);
  const account = current.byAccount[0];
  if (
    account !== undefined &&
    criteria.queues.some(
      (queue) => rankForQueue(account.ranks, queue) !== undefined,
    )
  ) {
    const fresh = { ...account.ranks, puuid: account.puuid };
    const stored = await climbStart(prisma, {
      competitionId,
      playerId: player.id,
      criteria,
    });
    return stored !== undefined &&
      stillOnOldLadder({
        climb,
        player,
        queues: criteria.queues,
        stored,
        fresh,
        now,
      })
      ? "keep"
      : fresh;
  }
  if (
    player.accounts.some(
      ({ region }) => rankedClosedUntil(region, now) !== null,
    )
  ) {
    return {};
  }
  return current.complete ? "remove" : "keep";
}

/** The starting ranks a climb has for a player, if it has any. */
async function climbStart(
  prisma: ExtendedPrismaClient,
  query: {
    competitionId: CompetitionId;
    playerId: PlayerId;
    criteria: MostRankClimbCriteria;
  },
): Promise<RanksAt | undefined> {
  const stored = await getStoredSnapshot(prisma, {
    ...query,
    snapshotType: "START",
  });
  return stored === null ? undefined : snapshotRanksAt(stored);
}

type ClimbSnapshotInput = {
  competitionId: CompetitionId;
  criteria: MostRankClimbCriteria;
  player: ClimbPlayer;
  climb: { startDate: Date; endDate: Date; regions: readonly Region[] };
  lookUp: RankLookup;
};

/** A rank competition's dates, and every server it has someone on. */
async function rankCompetitionOf(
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
  input: ClimbSnapshotInput,
): Promise<RankSnapshotData> {
  const { competitionId, criteria, player, climb, lookUp } = input;
  const start = await climbStart(prisma, {
    competitionId,
    playerId: player.id,
    criteria,
  });
  if (start === undefined || startIsFromNextLadder(climb, player, start)) {
    return {};
  }
  const end = await climbEndRanks({
    prisma,
    criteria,
    player,
    start,
    endDate: climb.endDate,
    now: new Date(),
    lookUp,
    closing: true,
  });
  return end === undefined ? {} : climbSnapshotData(end);
}

/**
 * The closing snapshot of a highest-rank competition for a player Riot gave no
 * answer for. Their recorded games are enough when there are any; otherwise it
 * waits for an answer as a climb does, and then says that none was recorded.
 */
async function unansweredHighestRank(
  prisma: ExtendedPrismaClient,
  input: {
    competitionId: CompetitionId;
    criteria: HighestRankCriteria;
    player: ClimbPlayer;
    serverId: DiscordGuildId;
  },
): Promise<RankSnapshotData> {
  const { competitionId, criteria, player, serverId } = input;
  const { startDate, endDate } = await rankCompetitionOf(
    prisma,
    competitionId,
    serverId,
  );
  for (const queueType of criteria.queues) {
    const recorded = await getHighestRankForPuuidsInWindow({
      prismaClient: prisma,
      puuids: player.accounts.map(({ puuid }) => puuid),
      queueType,
      startDate,
      endDate,
    });
    if (recorded !== undefined) return {};
  }
  if (closedTooLongAgo(endDate, new Date())) return { unrecorded: true };
  throw new Error(
    `Riot did not answer for player ${player.id.toString()} at the end of competition ${competitionId.toString()}, and Scout recorded no rank for them in it. Trying again on the next check.`,
  );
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
    snapshotToStore =
      byAccount[0]?.ranks ??
      (snapshotType === "END"
        ? await unansweredHighestRank(prisma, {
            competitionId,
            criteria,
            player: playerData,
            serverId,
          })
        : {});
  } else {
    const input = {
      competitionId,
      criteria,
      player: playerData,
      climb: await rankCompetitionOf(prisma, competitionId, serverId),
      lookUp,
    };
    const data =
      snapshotType === "END"
        ? await climbEndData(prisma, input)
        : await climbStartData(prisma, input);
    if (data === "keep" || data === "remove") {
      // They get a starting rank once they are placed. Keep one that is there
      // unless Riot has said it no longer stands.
      logger.info(
        `[Snapshots] No new START snapshot for player ${playerId.toString()} in MOST_RANK_CLIMB competition`,
      );
      if (data === "remove") {
        await prisma.competitionSnapshot.deleteMany({
          where: { competitionId, playerId, snapshotType },
        });
      }
      return;
    }
    snapshotToStore = data;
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
