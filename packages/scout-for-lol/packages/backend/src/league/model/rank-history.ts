import {
  type RiotMatchId,
  type LeaguePuuid,
  type Rank,
  type RankedQueueType,
  rankToLeaguePoints,
  RankSchema,
} from "@scout-for-lol/data";
import { prisma, type ExtendedPrismaClient } from "#src/database/index.ts";
import { createLogger } from "#src/logger.ts";

const logger = createLogger("rank-history");

/**
 * Store rank history for a match
 */
export async function saveMatchRankHistory(params: {
  matchId: RiotMatchId;
  puuid: LeaguePuuid;
  queueType: RankedQueueType;
  rankBefore: Rank | undefined;
  rankAfter: Rank | undefined;
  matchGameCreationTimestamp: number | undefined;
  matchGameEndTimestamp: number | undefined;
  prismaClient?: ExtendedPrismaClient | undefined;
  capturedAt?: Date | undefined;
}): Promise<void> {
  const {
    matchId,
    puuid,
    queueType,
    rankBefore,
    rankAfter,
    matchGameCreationTimestamp,
    matchGameEndTimestamp,
    prismaClient = prisma,
    capturedAt = new Date(),
  } = params;
  const matchGameCreationAt =
    matchGameCreationTimestamp === undefined
      ? null
      : new Date(matchGameCreationTimestamp);
  const matchGameEndAt =
    matchGameEndTimestamp === undefined
      ? null
      : new Date(matchGameEndTimestamp);

  await prismaClient.matchRankHistory.upsert({
    where: {
      matchId_puuid_queueType: { matchId, puuid, queueType },
    },
    create: {
      matchId,
      puuid,
      queueType,
      rankBefore: rankBefore ? JSON.stringify(rankBefore) : null,
      rankAfter: rankAfter ? JSON.stringify(rankAfter) : null,
      matchGameCreationAt,
      matchGameEndAt,
      capturedAt,
    },
    update: {
      rankBefore: rankBefore ? JSON.stringify(rankBefore) : null,
      rankAfter: rankAfter ? JSON.stringify(rankAfter) : null,
      matchGameCreationAt,
      matchGameEndAt,
      capturedAt,
    },
  });

  logger.info(
    `[saveMatchRankHistory] Saved rank history for ${puuid} in match ${matchId} (${queueType})`,
  );
}

/**
 * Read the rank history already captured for a specific match and player, if any.
 *
 * Per-guild post-match report preparation reuses a match's already-recorded
 * rank transition instead of refetching current LP and overwriting historical
 * rank data when a second guild prepares its report later.
 */
async function getMatchRankHistory(
  matchId: RiotMatchId,
  puuid: LeaguePuuid,
  queueType: RankedQueueType,
  prismaClient: ExtendedPrismaClient = prisma,
): Promise<{ before: Rank | undefined; after: Rank | undefined } | null> {
  const record = await prismaClient.matchRankHistory.findUnique({
    where: {
      matchId_puuid_queueType: { matchId, puuid, queueType },
    },
  });
  if (record === null) {
    return null;
  }
  return {
    before: parseStoredRank(record.rankBefore),
    after: parseStoredRank(record.rankAfter),
  };
}

/**
 * Return the already-captured rank transition for a match if one exists;
 * otherwise insert the player's current post-match rank against their latest
 * rank before the match without overwriting a concurrent writer.
 */
export async function captureOrReuseMatchRankHistory(params: {
  matchId: RiotMatchId;
  puuid: LeaguePuuid;
  queueType: RankedQueueType;
  currentRank: Rank | undefined;
  matchGameCreationTimestamp: number | undefined;
  matchGameEndTimestamp: number;
  prismaClient?: ExtendedPrismaClient | undefined;
}): Promise<{ before: Rank | undefined; after: Rank | undefined }> {
  const {
    matchId,
    puuid,
    queueType,
    currentRank,
    matchGameCreationTimestamp,
    matchGameEndTimestamp,
    prismaClient = prisma,
  } = params;
  const existing = await getMatchRankHistory(
    matchId,
    puuid,
    queueType,
    prismaClient,
  );
  if (existing !== null) {
    return existing;
  }
  const previousRank = await getLatestRankBefore(
    puuid,
    queueType,
    matchGameEndTimestamp,
    prismaClient,
  );
  const matchGameCreationAt =
    matchGameCreationTimestamp === undefined
      ? null
      : new Date(matchGameCreationTimestamp);
  const matchGameEndAt = new Date(matchGameEndTimestamp);
  const created = await prismaClient.matchRankHistory.createMany({
    data: [
      {
        matchId,
        puuid,
        queueType,
        rankBefore: previousRank ? JSON.stringify(previousRank) : null,
        rankAfter: currentRank ? JSON.stringify(currentRank) : null,
        matchGameCreationAt,
        matchGameEndAt,
        capturedAt: new Date(),
      },
    ],
    skipDuplicates: true,
  });
  if (created.count === 0) {
    const winner = await getMatchRankHistory(
      matchId,
      puuid,
      queueType,
      prismaClient,
    );
    if (winner !== null) {
      return winner;
    }
  } else {
    logger.info(
      `[saveMatchRankHistory] Saved rank history for ${puuid} in match ${matchId} (${queueType})`,
    );
  }
  return { before: previousRank, after: currentRank };
}

/**
 * Get the most recent rank before a specific timestamp
 */
export async function getLatestRankBefore(
  puuid: LeaguePuuid,
  queueType: RankedQueueType,
  beforeTimestamp: number,
  prismaClient: ExtendedPrismaClient = prisma,
): Promise<Rank | undefined> {
  const before = new Date(beforeTimestamp);
  const records = await prismaClient.matchRankHistory.findMany({
    where: {
      puuid,
      queueType,
      OR: [
        { matchGameEndAt: { lt: before } },
        { matchGameEndAt: null, capturedAt: { lt: before } },
      ],
    },
    orderBy: { capturedAt: "desc" },
    take: 50,
  });

  if (records.length === 0) {
    return undefined;
  }

  const record = records.toSorted((left, right) => {
    const leftTime = (left.matchGameEndAt ?? left.capturedAt).getTime();
    const rightTime = (right.matchGameEndAt ?? right.capturedAt).getTime();
    return rightTime - leftTime;
  })[0];
  return record?.rankAfter !== undefined &&
    record.rankAfter !== null &&
    record.rankAfter.length > 0
    ? RankSchema.parse(JSON.parse(record.rankAfter))
    : undefined;
}

export type RecordedRank = { rank: Rank; at: Date; matchId: RiotMatchId };

/** The rank a record holds and when Riot was asked for it. */
function heldRank(
  record: {
    matchId: RiotMatchId;
    rankAfter: string | null;
    capturedAt: Date;
  } | null,
): RecordedRank | undefined {
  const rank = parseStoredRank(record?.rankAfter ?? null);
  return record === null || rank === undefined
    ? undefined
    : { rank, at: record.capturedAt, matchId: record.matchId };
}

async function latestRankInRange(
  puuid: LeaguePuuid,
  queueType: RankedQueueType,
  range: { afterTimestamp?: number; timestamp: number },
  prismaClient: ExtendedPrismaClient,
): Promise<RecordedRank | undefined> {
  const boundary = new Date(range.timestamp);
  const after =
    range.afterTimestamp === undefined
      ? undefined
      : new Date(range.afterTimestamp);
  const [matched, legacy] = await Promise.all([
    prismaClient.matchRankHistory.findFirst({
      where: {
        puuid,
        queueType,
        matchGameEndAt: {
          ...(after === undefined ? {} : { gt: after }),
          lte: boundary,
        },
        ...(after === undefined ? {} : { matchGameCreationAt: { gt: after } }),
        ...(after === undefined ? {} : { capturedAt: { lte: boundary } }),
      },
      orderBy: { matchGameEndAt: "desc" },
    }),
    prismaClient.matchRankHistory.findFirst({
      where: {
        puuid,
        queueType,
        matchGameEndAt: null,
        capturedAt: {
          ...(after === undefined ? {} : { gt: after }),
          lte: boundary,
        },
      },
      orderBy: { capturedAt: "desc" },
    }),
  ]);
  const matchedTime = matched?.matchGameEndAt?.getTime() ?? -Infinity;
  const legacyTime = legacy?.capturedAt.getTime() ?? -Infinity;
  return heldRank(matchedTime >= legacyTime ? matched : legacy);
}

/** The last rank Riot gave for an account after one moment, up to another. */
export async function lastRankCapturedBetween(
  period: {
    puuid: LeaguePuuid;
    queueType: RankedQueueType;
    after: Date;
    until: Date;
  },
  prismaClient: ExtendedPrismaClient = prisma,
): Promise<Rank | undefined> {
  const { puuid, queueType, after, until } = period;
  const record = await prismaClient.matchRankHistory.findFirst({
    where: {
      puuid,
      queueType,
      rankAfter: { not: null },
      NOT: { rankAfter: "" },
      capturedAt: { gt: after, lte: until },
    },
    orderBy: [{ capturedAt: "desc" }, { matchGameEndAt: "desc" }],
  });
  return parseStoredRank(record?.rankAfter ?? null);
}

/** The last rank Riot gave for an account before a moment, and when. */
export async function lastRankCapturedBefore(
  query: { puuid: LeaguePuuid; queueType: RankedQueueType; before: Date },
  prismaClient: ExtendedPrismaClient = prisma,
): Promise<RecordedRank | undefined> {
  const { puuid, queueType, before } = query;
  return heldRank(
    await prismaClient.matchRankHistory.findFirst({
      where: {
        puuid,
        queueType,
        rankAfter: { not: null },
        NOT: { rankAfter: "" },
        capturedAt: { lt: before },
      },
      orderBy: [{ capturedAt: "desc" }, { matchGameEndAt: "desc" }],
    }),
  );
}

export async function getLatestRankAtOrBefore(
  puuid: LeaguePuuid,
  queueType: RankedQueueType,
  timestamp: number,
  prismaClient: ExtendedPrismaClient = prisma,
): Promise<Rank | undefined> {
  const latest = await latestRankInRange(
    puuid,
    queueType,
    { timestamp },
    prismaClient,
  );
  return latest?.rank;
}

export async function getLatestRankAfterAndAtOrBefore(
  puuid: LeaguePuuid,
  queueType: RankedQueueType,
  range: { afterTimestamp: number; timestamp: number },
  prismaClient: ExtendedPrismaClient = prisma,
): Promise<RecordedRank | undefined> {
  return await latestRankInRange(puuid, queueType, range, prismaClient);
}

function maxRank(
  left: Rank | undefined,
  right: Rank | undefined,
): Rank | undefined {
  if (left === undefined) {
    return right;
  }
  if (right === undefined) {
    return left;
  }
  return rankToLeaguePoints(right) > rankToLeaguePoints(left) ? right : left;
}

function parseStoredRank(serialized: string | null): Rank | undefined {
  return serialized === null || serialized.length === 0
    ? undefined
    : RankSchema.parse(JSON.parse(serialized));
}

export async function getHighestRankForPuuidsInWindow(params: {
  prismaClient: ExtendedPrismaClient;
  puuids: LeaguePuuid[];
  queueType: RankedQueueType;
  startDate: Date;
  endDate: Date;
  /** Leave out the rank from before each game, when a reset came between. */
  ignoreRankBefore?: boolean;
}): Promise<Rank | undefined> {
  const { prismaClient, puuids, queueType, startDate, endDate } = params;
  if (puuids.length === 0) {
    return undefined;
  }

  const records = await prismaClient.matchRankHistory.findMany({
    where: {
      puuid: { in: puuids },
      queueType,
      OR: [
        { matchGameEndAt: { gte: startDate, lte: endDate } },
        { matchGameEndAt: null, capturedAt: { gte: startDate, lte: endDate } },
      ],
    },
  });

  let highestRank: Rank | undefined;
  for (const record of records) {
    if (params.ignoreRankBefore !== true) {
      highestRank = maxRank(highestRank, parseStoredRank(record.rankBefore));
    }
    highestRank = maxRank(highestRank, parseStoredRank(record.rankAfter));
  }

  return highestRank;
}

export function getHigherRank(
  left: Rank | undefined,
  right: Rank | undefined,
): Rank | undefined {
  return maxRank(left, right);
}
