import {
  climbCountsFrom,
  serverRankResets,
} from "@scout-for-lol/data/rank-resets/next-rank-reset.ts";
import {
  isMasterOrAbove,
  rankForQueue,
  setRankForQueue,
  type LeaguePuuid,
  type MostRankClimbCriteria,
  type Rank,
  type RankedQueueType,
  type Ranks,
  type Region,
} from "@scout-for-lol/data";
import type { RankSnapshotData } from "@scout-for-lol/data/model/competitions/rank-snapshot.ts";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import { climbAccount } from "#src/league/competition/processors/most-rank-climb.ts";
import type { RankLookup } from "#src/league/competition/current-ranks.ts";
import type {
  HeldRank,
  PlayerWithAccounts,
  RanksAt,
} from "#src/league/competition/processors/types.ts";
import { lastRankCapturedBetween } from "#src/league/model/rank-history.ts";

export type ClimbPlayer = Pick<PlayerWithAccounts, "id" | "accounts">;

/** Every server a climb has someone on. */
export function climbRegions(players: readonly ClimbPlayer[]): Region[] {
  return [
    ...new Set(
      players.flatMap(({ accounts }) => accounts.map(({ region }) => region)),
    ),
  ];
}

/**
 * Whether starting ranks taken at `takenAt` still have to be taken again. A
 * climb that starts while Riot is changing servers over belongs to the new
 * ladder, so a player's climb counts from when their own server opens.
 */
export function startMustBeRetaken(
  climb: { startDate: Date },
  player: ClimbPlayer,
  takenAt: Date,
): boolean {
  return player.accounts.some(({ region }) => {
    const opens = climbCountsFrom(climb.startDate, region);
    return opens !== null && takenAt < opens;
  });
}

/**
 * Whether a reset has already ended the climb for a player on every server they
 * play on. The rank they hold now is on the next ladder, so it is no start.
 */
export function climbIsOver(
  climb: { startDate: Date },
  player: ClimbPlayer,
  now: Date,
): boolean {
  return player.accounts.every(
    ({ region }) =>
      climbCountsFrom(climb.startDate, region) === null &&
      serverRankResets(region, climb.startDate, now).some(
        ({ whose }) => whose === "everyone",
      ),
  );
}

/**
 * Whether a starting rank was taken on the ladder after the climb's: once a
 * reset had closed the server of the account it is from. Scout takes none then,
 * but versions from before 2027 did, for anyone still without one.
 */
export function startIsFromNextLadder(
  climb: { startDate: Date },
  player: ClimbPlayer,
  start: RanksAt,
): boolean {
  const account = climbAccount(player, start);
  return (
    account !== undefined &&
    climbIsOver(climb, { id: player.id, accounts: [account] }, start.at)
  );
}

/**
 * How long after a server was due to open a retaken start may still be waiting
 * for Riot to reset it. The announced time is only a day until Riot says more.
 */
const LATE_OPENING_MS = 24 * 60 * 60 * 1000;

/**
 * Whether Riot is still showing the old ladder when a start is taken again: a
 * new ladder starts its game count over, so it cannot have as many games.
 */
export function stillOnOldLadder(input: {
  climb: { startDate: Date };
  player: ClimbPlayer;
  queues: readonly RankedQueueType[];
  stored: RanksAt;
  fresh: RankSnapshotData;
  now: Date;
}): boolean {
  const { climb, player, queues, stored, fresh, now } = input;
  const account = climbAccount(player, stored);
  if (account === undefined || fresh.puuid !== stored.puuid) return false;
  const opens = climbCountsFrom(climb.startDate, account.region);
  if (
    opens === null ||
    stored.at >= opens ||
    now.getTime() >= opens.getTime() + LATE_OPENING_MS
  ) {
    return false;
  }
  return queues.some((queue) => {
    const before = rankForQueue(stored.ranks, queue);
    const after = rankForQueue(fresh, queue);
    return (
      before !== undefined &&
      after !== undefined &&
      after.wins + after.losses >= before.wins + before.losses
    );
  });
}

/**
 * Whether a player without a starting rank is known to have no rank yet. When
 * Riot does not answer, or says they have one, they are not without a rank:
 * their start is only still to be taken. Riot is not asked while their server
 * is still to open or once a reset ended their climb, because any rank it gave
 * would be on another ladder.
 */
export async function hasNoRankYet(input: {
  climb: { startDate: Date };
  player: ClimbPlayer;
  queues: readonly RankedQueueType[];
  now: Date;
  lookUp: RankLookup;
}): Promise<boolean> {
  const { climb, player, queues, now, lookUp } = input;
  if (startMustBeRetaken(climb, player, now) || climbIsOver(climb, player, now))
    return true;
  const { byAccount, complete } = await lookUp(player);
  return (
    complete &&
    byAccount.every(({ ranks }) =>
      queues.every((queue) => rankForQueue(ranks, queue) === undefined),
    )
  );
}

/**
 * The rank a reset stopped a climb at, or `undefined` when none did.
 *
 * Once a server has closed, Riot's answer may already be from after the reset,
 * so this is the last rank Scout recorded before the close, or the starting rank
 * when no ranked game was played since. A reset of only Master and above stops
 * the players who were there, and nobody else.
 */
async function rankAtReset(input: {
  prisma: ExtendedPrismaClient;
  account: { puuid: LeaguePuuid; region: Region };
  queue: RankedQueueType;
  startRank: Rank;
  startedAt: Date;
  endDate: Date;
  now: Date;
}): Promise<{ rank: Rank; held: HeldRank } | undefined> {
  const { prisma, account, queue, startRank, startedAt, endDate, now } = input;
  for (const reset of serverRankResets(account.region, startedAt, now)) {
    const stoppedEarly = reset.from < endDate;
    const until = stoppedEarly ? reset.from : endDate;
    const recorded = await lastRankCapturedBetween(
      { puuid: account.puuid, queueType: queue, after: startedAt, until },
      prisma,
    );
    const rank = recorded ?? startRank;
    if (reset.whose === "everyone") return { rank, held: { at: until } };
    if (isMasterOrAbove(rank.tier)) {
      return {
        rank,
        held: {
          at: until,
          ...(stoppedEarly ? { resetDay: reset.resetDay } : {}),
        },
      };
    }
  }
  return undefined;
}

/**
 * How long after a climb's end Riot's answer still counts as the rank at the
 * end, and so how long Scout waits for one. Lifecycle checks run every fifteen
 * minutes, so a first answer that fails is asked for again a few times.
 */
export const CLOSING_ANSWER_MS = 60 * 60 * 1000;

/** Whether an ending is too late for Riot's answer to be the rank at the end. */
export function closedTooLongAgo(endDate: Date, now: Date): boolean {
  return now.getTime() >= endDate.getTime() + CLOSING_ANSWER_MS;
}

/**
 * Where Scout last recorded a player inside a climb, for a closing rank Riot
 * did not give in time. With none recorded either it throws, so that the next
 * check asks again, until the wait is over.
 */
async function recordedClosingRank(input: {
  prisma: ExtendedPrismaClient;
  playerId: ClimbPlayer["id"];
  puuid: LeaguePuuid;
  queue: RankedQueueType;
  startedAt: Date;
  endDate: Date;
  now: Date;
}): Promise<Rank | undefined> {
  const { prisma, puuid, queue, startedAt, endDate, now } = input;
  const recorded = await lastRankCapturedBetween(
    { puuid, queueType: queue, after: startedAt, until: endDate },
    prisma,
  );
  if (recorded === undefined && !closedTooLongAgo(endDate, now)) {
    throw new Error(
      `Riot did not answer for player ${input.playerId.toString()} at the end of a climb, and Scout recorded no rank for them in it. Trying again on the next check.`,
    );
  }
  return recorded;
}

/** Riot's answer for one account now, or `undefined` when it gave none. */
async function answerNow(
  lookUp: RankLookup,
  player: ClimbPlayer,
  account: ClimbPlayer["accounts"][number],
): Promise<Ranks | undefined> {
  const current = await lookUp({ id: player.id, accounts: [account] });
  return current.byAccount[0]?.ranks;
}

/**
 * Where a climb stands now, or where a reset or its end left it. `closing` is
 * set for the rank a finished climb is scored on, which is one from its end and
 * is never left out just because Riot did not answer.
 */
export async function climbEndRanks(input: {
  prisma: ExtendedPrismaClient;
  criteria: MostRankClimbCriteria;
  player: ClimbPlayer;
  start: RanksAt;
  endDate: Date;
  now: Date;
  lookUp: RankLookup;
  closing?: boolean;
}): Promise<(RanksAt & { unrecorded: boolean }) | undefined> {
  const { prisma, criteria, player, start, endDate, now, lookUp } = input;
  const closing = input.closing === true;
  const account = climbAccount(player, start);
  if (account === undefined) return undefined;
  const ranks: Ranks = {};
  const held: NonNullable<RanksAt["held"]> = {};
  const live: RankedQueueType[] = [];
  for (const queue of criteria.queues) {
    const startRank = rankForQueue(start.ranks, queue);
    if (startRank === undefined) continue;
    const stopped = await rankAtReset({
      prisma,
      account,
      queue,
      startRank,
      startedAt: start.at,
      endDate,
      now,
    });
    if (stopped === undefined) {
      live.push(queue);
      continue;
    }
    setRankForQueue(ranks, queue, stopped.rank);
    held[queue] = stopped.held;
  }
  let unrecorded = false;
  const answer =
    live.length === 0 || (closing && closedTooLongAgo(endDate, now))
      ? undefined
      : await answerNow(lookUp, player, account);
  for (const queue of live) {
    if (answer !== undefined || !closing) {
      setRankForQueue(ranks, queue, answer && rankForQueue(answer, queue));
      continue;
    }
    const rank = await recordedClosingRank({
      prisma,
      playerId: player.id,
      puuid: account.puuid,
      queue,
      startedAt: start.at,
      endDate,
      now,
    });
    setRankForQueue(ranks, queue, rank);
    if (rank === undefined) unrecorded = true;
    else held[queue] = { at: endDate };
  }
  return { ranks, at: now, puuid: account.puuid, held, unrecorded };
}
