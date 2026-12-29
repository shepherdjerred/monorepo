import type { PlexPlaybackSession } from "#integrations/plex-playback.ts";
import {
  PLAYBACK_HOLD_RESET_KIND,
  parsePlaybackHoldStartedAt,
  playbackContinuesViewing,
  playbackNextHoldStartedAt,
  playbackPriorCompletedViewing,
  type PLAYBACK_HOLD_REASONS,
} from "#domain/household/playback.ts";
import type { Prisma } from "#generated/prisma/client.ts";

export async function recordHoldReset(
  tx: Prisma.TransactionClient,
  input: {
    serverMachineId: string;
    checkpoint: {
      collectionStartedAt: Date;
      observedAt: Date | null;
      rejectedAt: Date | null;
      resumedAt: Date | null;
    };
    reason: (typeof PLAYBACK_HOLD_REASONS)[number];
    now: Date;
  },
) {
  const prior = await tx.applicationEvent.findFirst({
    where: {
      kind: PLAYBACK_HOLD_RESET_KIND,
      payload: { path: ["serverMachineId"], equals: input.serverMachineId },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { payload: true },
  });
  const priorHoldStartedAt = parsePlaybackHoldStartedAt(
    prior?.payload,
    input.checkpoint.resumedAt,
  );
  const holdStartedAt = playbackNextHoldStartedAt(
    input.checkpoint,
    priorHoldStartedAt,
    input.now,
  );
  await tx.applicationEvent.create({
    data: {
      kind: PLAYBACK_HOLD_RESET_KIND,
      createdAt: input.now,
      payload: {
        serverMachineId: input.serverMachineId,
        reason: input.reason,
        resumedAt: input.now.toISOString(),
        holdStartedAt: holdStartedAt.toISOString(),
      },
    },
  });
}

export async function hasPriorCompletedViewing(
  tx: Prisma.TransactionClient,
  input: {
    serverMachineId: string;
    serverAccountId: string;
    userId: string | null;
    ratingKey: string;
    startedAt: Date;
    startProgressMs: number;
    excludeId?: string;
  },
): Promise<boolean> {
  const recent = await tx.playbackSession.findMany({
    where: {
      serverMachineId: input.serverMachineId,
      serverAccountId: input.serverAccountId,
      userId: input.userId,
      ratingKey: input.ratingKey,
      source: "plex",
      lastSeenAt: { lte: input.startedAt },
      ...(input.excludeId === undefined
        ? {}
        : { id: { not: input.excludeId } }),
    },
    orderBy: [{ lastSeenAt: "desc" }, { startedAt: "desc" }],
    select: {
      serverAccountId: true,
      ratingKey: true,
      userId: true,
      startedAt: true,
      stoppedAt: true,
      lastSeenAt: true,
      lastProgressMs: true,
      maxProgressMs: true,
      watchedMs: true,
      reportingCompleted: true,
    },
    take: 50,
  });
  return playbackPriorCompletedViewing(recent, input);
}

export async function findResumableSession(
  tx: Prisma.TransactionClient,
  session: PlexPlaybackSession,
  context: {
    serverMachineId: string;
    userId: string | null;
    now: Date;
    uniqueIds: ReadonlySet<string>;
  },
) {
  const latest = await tx.playbackSession.findFirst({
    where: {
      serverMachineId: context.serverMachineId,
      serverAccountId: session.serverAccountId,
      ratingKey: session.ratingKey,
      source: "plex",
      lastSeenAt: { lt: context.now },
    },
    orderBy: [{ lastSeenAt: "desc" }, { startedAt: "desc" }],
    include: { identities: { select: { sourceSessionId: true } } },
  });
  if (latest?.playerId !== session.playerId) return null;
  if (latest.state === "stopped" && latest.reportingCompleted) return null;
  if (
    latest.state !== "stopped" &&
    latest.identities.some((id) => context.uniqueIds.has(id.sourceSessionId))
  )
    return null;
  return playbackContinuesViewing(latest, {
    serverAccountId: session.serverAccountId,
    ratingKey: session.ratingKey,
    userId: context.userId,
    startedAt: context.now,
    startProgressMs: session.progressMs,
  })
    ? latest
    : null;
}
