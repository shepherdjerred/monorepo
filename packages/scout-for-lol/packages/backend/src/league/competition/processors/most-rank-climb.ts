import type { MostRankClimbCriteria } from "@scout-for-lol/data";
import {
  ladderPoints,
  ladderPointsChange,
  rankForQueue,
} from "@scout-for-lol/data";
import { createLogger } from "#src/logger.ts";

import type {
  LeaderboardEntry,
  PlayerWithAccounts,
  RanksAt,
} from "#src/league/competition/processors/types.ts";

const logger = createLogger("processors-most-rank-climb");

/**
 * The account a climb is measured on: the one its starting rank came from.
 * Snapshots from before Scout recorded that used the first to answer.
 */
export function climbAccount(
  player: Pick<PlayerWithAccounts, "accounts">,
  start: RanksAt,
) {
  return start.puuid === undefined
    ? player.accounts[0]
    : player.accounts.find(({ puuid }) => puuid === start.puuid);
}

/**
 * Process "Most Rank Climb" criteria
 * Calculates LP gained between competition start and end for each participant
 *
 * Uses snapshots taken at competition start (START) and end (END). A rank reset
 * stops a climb at the rank from before it (`climb-ranks.ts`). A ladder that
 * still crosses one has no climb to state, so it is left out like one the player
 * was unranked in.
 */
export function processMostRankClimb(
  participants: PlayerWithAccounts[],
  criteria: MostRankClimbCriteria,
  startSnapshots: Record<number, RanksAt>,
  endSnapshots: Record<number, RanksAt>,
): LeaderboardEntry[] {
  const entries: LeaderboardEntry[] = [];

  for (const participant of participants) {
    const start = startSnapshots[participant.id];
    const end = endSnapshots[participant.id];

    // Skip participants without complete snapshot data
    // This can happen when:
    // 1. Player was unranked when competition started (no START snapshot)
    // 2. Player hasn't played their placement matches yet (no END snapshot)
    // These players simply don't appear on the leaderboard until they have both snapshots
    if (!start) {
      logger.info(
        `[MostRankClimb] Skipping player ${participant.id.toString()} (${participant.alias}) - no START snapshot (likely unranked at competition start)`,
      );
      continue;
    }

    if (!end) {
      logger.info(
        `[MostRankClimb] Skipping player ${participant.id.toString()} (${participant.alias}) - no END snapshot`,
      );
      continue;
    }

    const account = climbAccount(participant, start);
    const components = criteria.queues.flatMap((queue) => {
      const startRank = rankForQueue(start.ranks, queue);
      const endRank = rankForQueue(end.ranks, queue);
      if (startRank === undefined || endRank === undefined) {
        return [];
      }
      const held = end.held?.[queue];
      const lpGained = ladderPointsChange(
        { rank: startRank, at: start.at },
        { rank: endRank, at: held?.at ?? end.at },
        account?.region,
      );
      if (lpGained === null) return [];
      return [
        {
          queue,
          startRank,
          endRank,
          startLP: ladderPoints(startRank),
          endLP: ladderPoints(endRank),
          lpGained,
          ...(held?.resetDay === undefined ? {} : { resetDay: held.resetDay }),
        },
      ];
    });

    if (components.length === 0) {
      logger.info(
        `[MostRankClimb] Skipping player ${participant.id.toString()} (${participant.alias}) - no selected ladder has complete snapshots`,
      );
      continue;
    }

    const winning = components.reduce((best, component) =>
      component.lpGained > best.lpGained ? component : best,
    );
    const combinedLpGained = components.reduce(
      (total, component) => total + component.lpGained,
      0,
    );

    const resetDay = components.find(
      (ladder) => ladder.resetDay !== undefined,
    )?.resetDay;

    entries.push({
      playerId: participant.id,
      playerName: participant.alias,
      score:
        criteria.aggregation === "MAX" ? winning.lpGained : combinedLpGained,
      metadata: {
        aggregation: criteria.aggregation,
        winningQueue: winning.queue,
        startRank: winning.startRank,
        endRank: winning.endRank,
        startLP: winning.startLP,
        endLP: winning.endLP,
        components,
        ...(resetDay === undefined
          ? {}
          : {
              resetNote: `Riot reset this player's rank on ${resetDay}.`,
            }),
      },
      discordId: participant.discordId,
    });
  }

  return entries;
}
