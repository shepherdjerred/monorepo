import {
  climbCountsFrom,
  rankResetDuringClimb,
  type NextRankReset,
} from "@scout-for-lol/data/rank-resets/next-rank-reset.ts";
import {
  parseCompetition,
  type CompetitionWithCriteria,
  type RankedQueueType,
  type Region,
} from "@scout-for-lol/data/index.ts";
import * as Sentry from "@sentry/bun";
import type { UnscopedPrismaClient } from "#src/database/tenancy/unscoped.ts";
import {
  climbIsOver,
  climbRegions,
  startMustBeRetaken,
  type ClimbPlayer,
} from "#src/league/competition/climb/climb-ranks.ts";
import type { RankLookup } from "#src/league/competition/current-ranks.ts";
import { createSnapshot } from "#src/league/competition/snapshots.ts";
import { createLogger } from "#src/logger.ts";

const logger = createLogger("competition-climb-resets");

/** A climb that is running, with everyone who ever joined it. */
async function runningClimbs(prismaClient: UnscopedPrismaClient) {
  const rows = await prismaClient.competition.findMany({
    where: {
      criteriaType: "MOST_RANK_CLIMB",
      isCancelled: false,
      startProcessedAt: { not: null },
      endProcessedAt: null,
    },
    include: {
      season: true,
      participants: {
        where: { joinedAt: { not: null } },
        include: { player: { include: { accounts: true } } },
      },
      snapshots: { where: { snapshotType: "START" } },
    },
  });
  return rows.flatMap(({ participants, snapshots, ...row }) => {
    try {
      return [
        {
          competition: parseCompetition(row),
          players: participants.map(({ player }) => player),
          startTakenAt: new Map(
            snapshots.map(({ playerId, snapshotTime }) => [
              playerId,
              snapshotTime,
            ]),
          ),
        },
      ];
    } catch (error) {
      // One that cannot be read must not keep the others from ending.
      logger.error(`Could not read competition ${row.id.toString()}:`, error);
      Sentry.captureException(error, {
        tags: { source: "climb-resets", competitionId: row.id.toString() },
      });
      return [];
    }
  });
}

export type ClimbStoppedByReset = {
  competition: CompetitionWithCriteria;
  reset: NextRankReset;
};

/**
 * The climbs a yearly rank reset has ended early. A climb is over once the last
 * of its players' servers has closed; each player's climb stopped at their own
 * server's close (`climb-ranks.ts`). A climb whose planned end comes first ends
 * as planned.
 *
 * One that follows a League season keeps the season's end, which is where its
 * dates come from. Riot closes a season within hours of a reset, not after one.
 */
export async function climbsStoppedByReset(
  prismaClient: UnscopedPrismaClient,
  now: Date,
): Promise<ClimbStoppedByReset[]> {
  const climbs = await runningClimbs(prismaClient);
  return climbs.flatMap(({ competition, players }) => {
    const { startDate, endDate, seasonId } = competition;
    if (startDate === null || endDate === null || seasonId !== null) return [];
    const reset = rankResetDuringClimb(
      { startDate, endDate },
      climbRegions(players),
    );
    return reset !== null && reset.closesBy < endDate && reset.closesBy <= now
      ? [{ competition, reset }]
      : [];
  });
}

/** Whether Scout has recorded a rank for one of a player's accounts since. */
async function hasRankSince(
  prismaClient: UnscopedPrismaClient,
  query: {
    player: ClimbPlayer;
    queues: readonly RankedQueueType[];
    since: Date;
  },
): Promise<boolean> {
  const { player, queues, since } = query;
  const record = await prismaClient.matchRankHistory.findFirst({
    where: {
      puuid: { in: player.accounts.map(({ puuid }) => puuid) },
      queueType: { in: [...queues] },
      rankAfter: { not: null },
      NOT: { rankAfter: "" },
      capturedAt: { gt: since },
    },
    select: { id: true },
  });
  return record !== null;
}

/** Whether a player's starting rank has to be taken on this check. */
async function startIsDue(
  prismaClient: UnscopedPrismaClient,
  input: {
    climb: { startDate: Date; endDate: Date; regions: readonly Region[] };
    queues: readonly RankedQueueType[];
    player: ClimbPlayer;
    takenAt: Date | undefined;
    now: Date;
  },
): Promise<boolean> {
  const { climb, queues, player, takenAt, now } = input;
  if (now >= climb.endDate || climbIsOver(climb, player, now)) return false;
  const opens = player.accounts.flatMap(
    ({ region }) =>
      climbCountsFrom(climb.startDate, climb.regions, region) ?? [],
  );
  if (opens.some((at) => now < at)) return false;
  if (takenAt !== undefined) return startMustBeRetaken(climb, player, takenAt);
  const since = Math.max(
    climb.startDate.getTime(),
    ...opens.map((at) => at.getTime()),
  );
  return await hasRankSince(prismaClient, {
    player,
    queues,
    since: new Date(since),
  });
}

/**
 * Take the starting ranks that a rank reset left open.
 *
 * A climb that started while servers were changing over takes them again once a
 * player's server is open. Everyone is then close to unranked, so a player with
 * no starting rank yet gets one when a recorded game shows they were placed,
 * whether or not the climb posts scheduled updates.
 */
export async function settleClimbStarts(
  prismaClient: UnscopedPrismaClient,
  now: Date,
  lookUp?: RankLookup,
): Promise<void> {
  for (const climb of await runningClimbs(prismaClient)) {
    const { competition, players, startTakenAt } = climb;
    const { startDate, endDate, criteria, id } = competition;
    if (
      startDate === null ||
      endDate === null ||
      criteria.type !== "MOST_RANK_CLIMB"
    ) {
      continue;
    }
    const regions = climbRegions(players);
    for (const player of players) {
      const due = await startIsDue(prismaClient, {
        climb: { startDate, endDate, regions },
        queues: criteria.queues,
        player,
        takenAt: startTakenAt.get(player.id),
        now,
      });
      if (!due) continue;
      try {
        await createSnapshot(
          prismaClient,
          {
            competitionId: id,
            playerId: player.id,
            serverId: competition.serverId,
            snapshotType: "START",
            criteria,
          },
          lookUp,
        );
      } catch (error) {
        logger.error(
          `Could not take a starting rank in competition ${id.toString()}; trying again on the next check:`,
          error,
        );
        Sentry.captureException(error, {
          tags: {
            source: "climb-start-after-reset",
            competitionId: id.toString(),
          },
        });
      }
    }
  }
}
