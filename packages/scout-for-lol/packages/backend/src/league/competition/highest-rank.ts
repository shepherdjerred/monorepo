import { climbCountsFrom } from "@scout-for-lol/data/rank-resets/next-rank-reset.ts";
import { rankResetBetween } from "@scout-for-lol/data/seasons.ts";
import {
  isMasterOrAbove,
  rankForQueue,
  type CompetitionId,
  type HighestRankCriteria,
  type Rank,
  type RankedQueueType,
  type Region,
} from "@scout-for-lol/data";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import {
  mayBeOldLadder,
  type ClimbPlayer,
} from "#src/league/competition/climb/climb-ranks.ts";
import type {
  CurrentRanks,
  RankLookup,
} from "#src/league/competition/current-ranks.ts";
import {
  getStoredSnapshot,
  snapshotRanks,
} from "#src/league/competition/snapshot-store.ts";
import {
  getHigherRank,
  getHighestRankForPuuidsInWindow,
  lastRankCapturedBefore,
} from "#src/league/model/rank-history.ts";

/** When a highest-rank competition runs. */
type RankWindow = { startDate: Date; endDate: Date };

/**
 * When a competition begins to count an account's ranks. One that starts while
 * Riot is changing servers over belongs to the new ladder, as a climb does, so
 * each account counts from when its own server opens.
 */
function countsFrom(startDate: Date, region: Region): Date {
  return climbCountsFrom(startDate, region) ?? startDate;
}

/** The accounts whose rank with Riot now is on the competition's ladder. */
function accountsOnLadder<T extends { region: Region }>(
  startDate: Date,
  accounts: readonly T[],
  now: Date,
): T[] {
  return accounts.filter(({ region }) => countsFrom(startDate, region) <= now);
}

/** Whether an account counts only ranks from after the last yearly reset. */
function isOnNewLadder(startDate: Date, region: Region, now: Date): boolean {
  return (
    climbCountsFrom(startDate, region) !== null ||
    !rankResetBetween(startDate, now, true, region)
  );
}

/**
 * Riot's answer now for the accounts a competition already counts. In a
 * competition on the new ladder, a rank that may still be from before the reset
 * is given as none: Riot can be late to reset them.
 */
export async function ranksOnLadder(
  prisma: ExtendedPrismaClient,
  competition: { criteria: HighestRankCriteria; startDate: Date },
  player: ClimbPlayer,
  lookUp: RankLookup,
): Promise<CurrentRanks> {
  const { startDate, criteria } = competition;
  const now = new Date();
  const accounts = accountsOnLadder(startDate, player.accounts, now);
  const { byAccount, complete } = await lookUp({ id: player.id, accounts });
  const query = {
    prisma,
    player,
    queues: criteria.queues,
    stored: undefined,
    now,
  };
  const onLadder = byAccount.map(async (answer) => {
    const account = accounts.find(({ puuid }) => puuid === answer.puuid);
    const isOld =
      account !== undefined &&
      isOnNewLadder(startDate, account.region, now) &&
      (await mayBeOldLadder(query, answer));
    return isOld ? { ...answer, ranks: {} } : answer;
  });
  return { byAccount: await Promise.all(onLadder), complete };
}

/** One player in a highest-rank competition. */
export type HighestRankPlayer = {
  competitionId: CompetitionId;
  criteria: HighestRankCriteria;
  player: ClimbPlayer;
  window: RankWindow;
};

/**
 * The rank a player held when a competition started, if a reset has taken it
 * since. Riot no longer gives it then, and without a recorded game nothing else
 * says that they held it.
 */
async function rankLostToReset(
  prisma: ExtendedPrismaClient,
  { competitionId, criteria, player, window }: HighestRankPlayer,
  queueType: RankedQueueType,
): Promise<Rank | undefined> {
  const { startDate, endDate } = window;
  const stored = await getStoredSnapshot(prisma, {
    competitionId,
    playerId: player.id,
    snapshotType: "START",
    criteria,
  });
  const ranks = snapshotRanks(stored?.data);
  const rank = ranks && rankForQueue(ranks, queueType);
  if (stored === null || rank === undefined) return undefined;
  const wasReset = player.accounts.some(
    ({ region }) =>
      climbCountsFrom(startDate, region) === null &&
      !rankResetBetween(startDate, stored.takenAt, true, region) &&
      rankResetBetween(startDate, endDate, isMasterOrAbove(rank.tier), region),
  );
  return wasReset ? rank : undefined;
}

/**
 * The highest rank Scout knows a player held while a competition ran.
 *
 * A game also records the rank before it, which counts because the player held
 * it when the competition started. Not when a reset came between: it is then
 * last season's final rank, and the player's first game would score it. A last
 * game that ended as the server closed is recorded minutes later, so anything up
 * to the server's opening is from before.
 */
export async function highestRecordedRank(
  prisma: ExtendedPrismaClient,
  input: HighestRankPlayer,
  queueType: RankedQueueType,
): Promise<Rank | undefined> {
  const { player, window } = input;
  let highest = await rankLostToReset(prisma, input, queueType);
  for (const { puuid, region } of player.accounts) {
    const startDate = countsFrom(window.startDate, region);
    const before = await lastRankCapturedBefore(
      { puuid, queueType, before: startDate },
      prisma,
    );
    const wasReset =
      before !== undefined &&
      rankResetBetween(
        before.at,
        startDate,
        isMasterOrAbove(before.rank.tier),
        region,
      );
    highest = getHigherRank(
      highest,
      await getHighestRankForPuuidsInWindow({
        prismaClient: prisma,
        puuids: [puuid],
        queueType,
        startDate,
        endDate: window.endDate,
        ignoreRankBefore: wasReset,
      }),
    );
  }
  return highest;
}
