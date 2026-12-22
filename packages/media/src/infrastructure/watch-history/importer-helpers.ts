import type { Prisma } from "#generated/prisma/client.ts";
import type { Database } from "#infrastructure/database.ts";
import { snapshotHash } from "#shared/encoding/hash.ts";
import type { WatchHistoryEntry } from "#shared/watch-history/contract.ts";
import type { ResolvedPlexGuid } from "./guid-resolver.ts";

export type ResolvedUser = {
  userId: string;
  plexAccountId: string;
  serverAccountId: string | null;
};

export type UserLookup = {
  byUserId: Map<string, ResolvedUser>;
  byPlexAccountId: Map<string, ResolvedUser>;
  byServerAccountId: Map<string, ResolvedUser>;
};

export type PreparedEntry = {
  entry: WatchHistoryEntry;
  user: ResolvedUser;
  serverMachineId: string;
  resolved: ResolvedPlexGuid | null;
};

export async function loadUserLookup(
  db: Database,
  serverMachineId?: string,
): Promise<UserLookup> {
  const [users, mappings] = await Promise.all([
    db.mediaUser.findMany({ select: { id: true, plexAccountId: true } }),
    db.plexIdentityMapping.findMany({
      where: serverMachineId === undefined ? {} : { serverMachineId },
      select: {
        userId: true,
        serverAccountId: true,
        user: { select: { plexAccountId: true } },
      },
    }),
  ]);
  const byUserId = new Map<string, ResolvedUser>();
  const byPlexAccountId = new Map<string, ResolvedUser>();
  const byServerAccountId = new Map<string, ResolvedUser>();
  for (const user of users) {
    const info: ResolvedUser = {
      userId: user.id,
      plexAccountId: user.plexAccountId,
      serverAccountId: null,
    };
    byUserId.set(user.id, info);
    byPlexAccountId.set(user.plexAccountId, info);
  }
  for (const mapping of mappings) {
    if (mapping.serverAccountId === null) continue;
    const info: ResolvedUser = {
      userId: mapping.userId,
      plexAccountId: mapping.user.plexAccountId,
      serverAccountId: mapping.serverAccountId,
    };
    byUserId.set(mapping.userId, info);
    byPlexAccountId.set(mapping.user.plexAccountId, info);
    byServerAccountId.set(mapping.serverAccountId, info);
  }
  return { byUserId, byPlexAccountId, byServerAccountId };
}

export function matchEntryUser(
  entry: WatchHistoryEntry,
  lookup: UserLookup,
): ResolvedUser | null {
  if (entry.userId !== undefined) {
    return lookup.byUserId.get(entry.userId) ?? null;
  }
  if (entry.plexAccountId !== undefined) {
    return (
      lookup.byPlexAccountId.get(entry.plexAccountId) ??
      lookup.byServerAccountId.get(entry.plexAccountId) ??
      null
    );
  }
  if (entry.serverAccountId !== undefined) {
    return (
      lookup.byServerAccountId.get(entry.serverAccountId) ??
      lookup.byPlexAccountId.get(entry.serverAccountId) ??
      null
    );
  }
  return null;
}

export async function upsertHistoricalViewRow(
  tx: Prisma.TransactionClient,
  item: PreparedEntry,
): Promise<{
  inserted: boolean;
  watchCountDelta: number;
  episodesWatchedDelta: number;
}> {
  const { entry, user, serverMachineId } = item;
  if (entry.sourceViewId === undefined) {
    return {
      inserted: true,
      watchCountDelta: entry.viewCount,
      episodesWatchedDelta: entry.kind === "episode" ? 1 : 0,
    };
  }
  const viewedAt = new Date(entry.viewedAt);
  const sourceViewId = BigInt(entry.sourceViewId);
  const viewKind = entry.kind === "movie" ? "movie" : "episode";
  const serverAccountId =
    entry.serverAccountId ?? user.serverAccountId ?? user.plexAccountId;
  const digest = snapshotHash({
    source: entry.viewSource,
    sourceViewId: entry.sourceViewId,
    serverAccountId,
    guid: entry.guid,
    seriesGuid: entry.seriesGuid,
    kind: viewKind,
    title: entry.title,
    seriesTitle: entry.seriesTitle,
    seasonNumber: entry.seasonNumber,
    episodeNumber: entry.episodeNumber,
    viewedAt: viewedAt.toISOString(),
    viewCount: entry.viewCount,
  });

  const key = { serverMachineId, source: entry.viewSource, sourceViewId };
  const existing = await tx.plexHistoricalView.findUnique({
    where: { serverMachineId_source_sourceViewId: key },
    select: {
      viewCount: true,
      sourceSnapshotDigest: true,
      boundPlexAccountId: true,
    },
  });

  if (existing === null) {
    await tx.plexHistoricalView.create({
      data: {
        ...key,
        serverAccountId,
        boundPlexAccountId: user.plexAccountId,
        guid: entry.guid,
        seriesGuid: entry.seriesGuid,
        kind: viewKind,
        title: entry.title,
        seriesTitle: entry.seriesTitle,
        seasonNumber: entry.seasonNumber,
        episodeNumber: entry.episodeNumber,
        viewedAt,
        viewCount: entry.viewCount,
        sourceSnapshotDigest: digest,
      },
    });
    return {
      inserted: true,
      watchCountDelta: entry.viewCount,
      episodesWatchedDelta: entry.kind === "episode" ? 1 : 0,
    };
  }

  if (
    existing.sourceSnapshotDigest !== digest ||
    existing.boundPlexAccountId === null
  ) {
    await tx.plexHistoricalView.update({
      where: { serverMachineId_source_sourceViewId: key },
      data: {
        boundPlexAccountId: existing.boundPlexAccountId ?? user.plexAccountId,
        guid: entry.guid,
        seriesGuid: entry.seriesGuid,
        title: entry.title,
        seriesTitle: entry.seriesTitle,
        seasonNumber: entry.seasonNumber,
        episodeNumber: entry.episodeNumber,
        viewedAt,
        viewCount: entry.viewCount,
        sourceSnapshotDigest: digest,
      },
    });
  }
  return {
    inserted: false,
    watchCountDelta: Math.max(0, entry.viewCount - (existing.viewCount ?? 1)),
    episodesWatchedDelta: 0,
  };
}
