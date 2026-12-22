import type { Prisma } from "#generated/prisma/client.ts";
import type { Database } from "#infrastructure/database.ts";
import { recordLiveWatchSummary } from "./summary.ts";

/**
 * Cleanly activates or seals `PlaybackCollector` without requiring legacy
 * Tautulli handoff proof gates. Idempotent: preserves an earlier
 * `collectionStartedAt` once set.
 */
export async function activatePlaybackCollector(
  db: Database,
  serverMachineId: string,
  startedAt: Date = new Date(),
): Promise<{ collectionStartedAt: string; version: number }> {
  const existing = await db.playbackCollector.findUnique({
    where: { serverMachineId },
  });
  if (existing?.collectionStartedAt != null) {
    return {
      collectionStartedAt: existing.collectionStartedAt.toISOString(),
      version: existing.version,
    };
  }
  const updated = await db.playbackCollector.upsert({
    where: { serverMachineId },
    create: {
      serverMachineId,
      collectionStartedAt: startedAt,
      version: 1,
    },
    update: {
      collectionStartedAt: startedAt,
      version: { increment: 1 },
    },
  });
  return {
    collectionStartedAt: (
      updated.collectionStartedAt ?? startedAt
    ).toISOString(),
    version: updated.version,
  };
}

/**
 * Upserts `UserWatchSummary` when a live Plex playback session finishes
 * (`reportingCompleted`) by resolving its ratingKey through `PlexBinding`.
 */
export async function syncCompletedPlaybackSummary(
  tx: Prisma.TransactionClient,
  input: {
    serverMachineId: string;
    ratingKey: string;
    userId: string | null;
    watchedAt: Date;
  },
): Promise<void> {
  if (input.userId === null) return;
  const binding = await tx.plexBinding.findFirst({
    where: {
      serverMachineId: input.serverMachineId,
      ratingKey: input.ratingKey,
    },
    select: { mediaId: true },
  });
  if (binding === null) return;
  await recordLiveWatchSummary(tx, {
    userId: input.userId,
    mediaId: binding.mediaId,
    watchedAt: input.watchedAt,
    source: "plex",
  });
}
