import {
  type RankSnapshotData,
  RankSnapshotDataSchema,
} from "@scout-for-lol/data/model/competitions/rank-snapshot.ts";
import {
  type CachedLeaderboard,
  type CompetitionCriteria,
  type CompetitionId,
  type GamesPlayedSnapshotData,
  getSnapshotSchemaForCriteria,
  type PlayerId,
  rankForQueue,
  type RankedQueueType,
  type Ranks,
  type SnapshotType,
  type WinsSnapshotData,
} from "@scout-for-lol/data/index.ts";
import type { RanksAt } from "#src/league/competition/processors/types.ts";
import type { ExtendedPrismaClient } from "#src/database/index.ts";

/**
 * Get a snapshot for a player in a competition
 *
 * @param prisma Prisma client instance
 * @param competitionId Competition ID
 * @param playerId Player ID
 * @param snapshotType Type of snapshot (START or END)
 * @param criteria Competition criteria (needed to parse the snapshot data correctly)
 * @returns Parsed snapshot data, or null if snapshot doesn't exist
 */
export async function getSnapshot(
  prisma: ExtendedPrismaClient,
  params: {
    competitionId: CompetitionId;
    playerId: PlayerId;
    snapshotType: SnapshotType;
    criteria: CompetitionCriteria;
  },
): Promise<StoredSnapshot["data"] | null> {
  const stored = await getStoredSnapshot(prisma, params);
  return stored?.data ?? null;
}

export type StoredSnapshot = {
  data: RankSnapshotData | GamesPlayedSnapshotData | WinsSnapshotData;
  takenAt: Date;
};

/** The snapshot and when it was taken, which is not always the start or end. */
export async function getStoredSnapshot(
  prisma: ExtendedPrismaClient,
  params: {
    competitionId: CompetitionId;
    playerId: PlayerId;
    snapshotType: SnapshotType;
    criteria: CompetitionCriteria;
  },
): Promise<StoredSnapshot | null> {
  const { competitionId, playerId, snapshotType, criteria } = params;
  const snapshot = await prisma.competitionSnapshot.findUnique({
    where: {
      competitionId_playerId_snapshotType: {
        competitionId,
        playerId,
        snapshotType,
      },
    },
  });

  if (!snapshot) {
    return null;
  }

  // Parse the JSON string
  const snapshotData: unknown = JSON.parse(snapshot.snapshotData);

  // Get the appropriate schema for validation
  const schema = getSnapshotSchemaForCriteria(criteria);

  // Validate and return
  return {
    data: schema.parse(snapshotData),
    takenAt: snapshot.snapshotTime,
  };
}

export function hasAnyRank(ranks: Ranks | undefined): boolean {
  return (
    ranks !== undefined &&
    (ranks.solo !== undefined ||
      ranks.flex !== undefined ||
      ranks.ranked5s !== undefined)
  );
}

export function snapshotRanks(snapshot: unknown): Ranks | undefined {
  const parsed = RankSnapshotDataSchema.safeParse(snapshot);
  if (!parsed.success) return undefined;
  const { solo, flex, ranked5s } = parsed.data;
  const ranks = { solo, flex, ranked5s };
  return hasAnyRank(ranks) ? ranks : undefined;
}

export function snapshotRanksAt(snapshot: StoredSnapshot): RanksAt | undefined {
  const ranks = snapshotRanks(snapshot.data);
  if (ranks === undefined) return undefined;
  const { puuid, held = {} } = RankSnapshotDataSchema.parse(snapshot.data);
  return {
    ranks,
    at: snapshot.takenAt,
    ...(puuid === undefined ? {} : { puuid }),
    held: Object.fromEntries(
      Object.entries(held).map(([queue, { at, ...reset }]) => [
        queue,
        { ...reset, at: new Date(at) },
      ]),
    ),
  };
}

/**
 * Whether closing ranks are Riot's answer. The ones Scout had to take from its
 * own records say when they were `held`, or that there were none.
 */
export function isRiotsAnswer(
  snapshot: StoredSnapshot,
  queues: readonly RankedQueueType[],
): boolean {
  const data = RankSnapshotDataSchema.parse(snapshot.data);
  const { held = {}, unrecorded } = data;
  return (
    unrecorded !== true &&
    (Object.keys(held).length === 0 ||
      queues.some(
        (queue) =>
          rankForQueue(data, queue) !== undefined && held[queue] === undefined,
      ))
  );
}

/** A climb's closing ranks as they are stored, for {@link snapshotRanksAt}. */
export function climbSnapshotData(
  end: RanksAt & { unrecorded: boolean },
): RankSnapshotData {
  const { ranks, puuid, held = {} } = end;
  if (end.unrecorded && !hasAnyRank(ranks)) return { puuid, unrecorded: true };
  return {
    ...ranks,
    puuid,
    held: Object.fromEntries(
      Object.entries(held).map(([queue, { at, ...reset }]) => [
        queue,
        { ...reset, at: at.toISOString() },
      ]),
    ),
  };
}

/** The players a finished competition has no closing rank for at all. */
export async function playersWithoutRecordedRank(
  prisma: ExtendedPrismaClient,
  competitionId: CompetitionId,
): Promise<NonNullable<CachedLeaderboard["unrecorded"]>> {
  const snapshots = await prisma.competitionSnapshot.findMany({
    where: { competitionId, snapshotType: "END" },
    include: { player: { select: { alias: true } } },
    orderBy: { playerId: "asc" },
  });
  return snapshots.flatMap(({ playerId, player, snapshotData }) => {
    const stored = RankSnapshotDataSchema.safeParse(JSON.parse(snapshotData));
    return stored.success && stored.data.unrecorded === true
      ? [{ playerId, playerName: player.alias }]
      : [];
  });
}
