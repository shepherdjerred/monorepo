import type { Database } from "#infrastructure/database.ts";
import type {
  PlexPlaybackPoll,
  PlexPlaybackSession,
} from "#integrations/plex-playback.ts";
import {
  MINIMUM_PLAY_MS,
  playbackAdvance,
  playbackCompleted,
  playbackHoldResetReason,
  playbackIdentityUse,
  type PlaybackRejection,
} from "#domain/household/playback.ts";
import type { Prisma } from "#generated/prisma/client.ts";
import { syncCompletedPlaybackSummary } from "#infrastructure/watch-history/live-sync.ts";
import { invalidatePlaybackStatisticsCache } from "#infrastructure/watch-history/history-stats.ts";
import {
  findResumableSession,
  hasPriorCompletedViewing,
  recordHoldReset,
} from "./collector-store.ts";

type PlaybackSessionClient = {
  sessions: (
    signal?: AbortSignal,
  ) => Promise<PlexPlaybackSession[] | PlexPlaybackPoll>;
};

type ObserveContext = {
  serverMachineId: string;
  userId: string | null;
  now: Date;
  uniqueIds: ReadonlySet<string>;
};

/** Whole-server observation, with a separate owner-scoped Plex token and model. */
export class PrismaPlaybackCollector {
  constructor(
    private readonly database: Database,
    private readonly client: PlaybackSessionClient,
    private readonly serverMachineId: string,
    private readonly clock = () => new Date(),
  ) {}

  async reconcile(signal?: AbortSignal) {
    // Order samples by request start. A late empty response must not close
    // sessions seen by a newer poll or cross the sealed history boundary.
    const now = this.clock();
    const poll = await this.client.sessions(signal);
    const sessions = Array.isArray(poll) ? poll : poll.sessions;
    const unparseable = Array.isArray(poll) ? 0 : poll.rejectedSessions;
    // A failed or incomplete Plex response never finalizes prior sessions.
    const { unique, duplicates } = separateDuplicates(sessions);
    const result = await this.database.$transaction(
      (tx) =>
        reconcileTransaction(tx, {
          serverMachineId: this.serverMachineId,
          unique,
          duplicates,
          unparseable,
          observedTotal: sessions.length + unparseable,
          now,
        }),
      { timeout: 30_000 },
    );
    if (result.observed > 0 || result.completed > 0)
      invalidatePlaybackStatisticsCache();
    return result;
  }

  /** Native progress only. Callers still prove current account/item association and availability. */
  async lastMeaningfulProgress(
    userId: string,
    ratingKeys: readonly string[],
  ): Promise<Date | null> {
    if (ratingKeys.length === 0) return null;
    const result = await this.database.playbackSession.aggregate({
      where: {
        serverMachineId: this.serverMachineId,
        source: "plex",
        userId,
        ratingKey: { in: [...ratingKeys] },
        meaningfulProgressAt: { not: null },
      },
      _max: { meaningfulProgressAt: true },
    });
    return result._max.meaningfulProgressAt;
  }
}

async function reconcileTransaction(
  tx: Prisma.TransactionClient,
  input: {
    serverMachineId: string;
    unique: readonly PlexPlaybackSession[];
    duplicates: readonly PlexPlaybackSession[];
    unparseable: number;
    observedTotal: number;
    now: Date;
  },
) {
  const { serverMachineId, unique, duplicates, unparseable, now } = input;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`media-playback:${serverMachineId}`}))`;
  const checkpoint = await tx.playbackCollector.findUnique({
    where: { serverMachineId },
  });
  if (
    checkpoint?.collectionStartedAt == null ||
    now < checkpoint.collectionStartedAt
  )
    return { observed: 0, completed: 0, rejections: [] };
  if (checkpoint.observedAt !== null && checkpoint.observedAt >= now)
    return { observed: input.observedTotal, completed: 0, rejections: [] };
  const { userIds, active } = await loadReconcileState(tx, serverMachineId);
  const uniqueIds = new Set(unique.map((session) => session.sessionId));
  const observed = new Set<string>();
  const rejections: PlaybackRejection[] = [
    ...Array.from({ length: unparseable }, () => "unparseable" as const),
    ...duplicates.map(() => "duplicate" as const),
  ];
  let completed = 0;
  for (const session of unique) {
    const result = await observeSession(tx, session, {
      serverMachineId,
      userId: userIds.get(session.serverAccountId) ?? null,
      now,
      uniqueIds,
    });
    observed.add(result.id);
    if (result.completed) completed++;
    if (result.changed) rejections.push("viewer_or_player_changed");
  }
  const unobserved = active.filter((row) => !observed.has(row.id));
  await closeUnobserved(tx, serverMachineId, unobserved);
  completed += unobserved.length;
  const holdCheckpoint = {
    ...checkpoint,
    collectionStartedAt: checkpoint.collectionStartedAt,
  };
  const holdReason = playbackHoldResetReason(holdCheckpoint, rejections, now);
  await tx.playbackCollector.update({
    where: { serverMachineId },
    data: {
      observedAt: now,
      ...(rejections.length > 0 ? { rejectedAt: now } : {}),
      ...(holdReason === null ? {} : { resumedAt: now }),
      rejectedSessions: { increment: rejections.length },
      version: { increment: 1 },
    },
  });
  if (holdReason !== null)
    await recordHoldReset(tx, {
      serverMachineId,
      checkpoint: holdCheckpoint,
      reason: holdReason,
      now,
    });
  return { observed: input.observedTotal, completed, rejections };
}

async function loadReconcileState(
  tx: Prisma.TransactionClient,
  serverMachineId: string,
) {
  const mappings = await tx.plexIdentityMapping.findMany({
    where: { serverMachineId, verifiedAt: { not: null } },
    select: { serverAccountId: true, userId: true },
  });
  const userIds = new Map(
    mappings.flatMap((mapping) =>
      mapping.serverAccountId === null
        ? []
        : [[mapping.serverAccountId, mapping.userId] as const],
    ),
  );
  const active = await tx.playbackSession.findMany({
    where: { serverMachineId, state: { not: "stopped" }, source: "plex" },
    select: {
      id: true,
      lastSeenAt: true,
      ratingKey: true,
      userId: true,
      reportingCompleted: true,
    },
    take: 1001,
  });
  if (active.length > 1000)
    throw new Error("Active playback reconciliation exceeds its bounded page");
  return { userIds, active };
}

async function closeUnobserved(
  tx: Prisma.TransactionClient,
  serverMachineId: string,
  rows: readonly {
    id: string;
    lastSeenAt: Date;
    ratingKey: string;
    userId: string | null;
    reportingCompleted: boolean;
  }[],
) {
  for (const row of rows) {
    // The last observed timestamp is the evidence boundary, not the next poll time.
    await tx.playbackSession.update({
      where: { id: row.id },
      data: { state: "stopped", stoppedAt: row.lastSeenAt },
    });
    if (row.reportingCompleted)
      await syncCompletedPlaybackSummary(tx, {
        serverMachineId,
        ratingKey: row.ratingKey,
        userId: row.userId,
        watchedAt: row.lastSeenAt,
      });
  }
}

/** Sessions sharing one id cannot be told apart, so none of them is recorded. */
function separateDuplicates(sessions: readonly PlexPlaybackSession[]) {
  const counts = new Map<string, number>();
  for (const { sessionId } of sessions)
    counts.set(sessionId, (counts.get(sessionId) ?? 0) + 1);
  const isUnique = (session: PlexPlaybackSession) =>
    counts.get(session.sessionId) === 1;
  return {
    unique: sessions.filter((session) => isUnique(session)),
    duplicates: sessions.filter((session) => !isUnique(session)),
  };
}

async function updateExistingSession(
  tx: Prisma.TransactionClient,
  previous: {
    id: string;
    state: string;
    startedAt: Date;
    lastSeenAt: Date;
    lastProgressMs: number;
    maxProgressMs: number;
    watchedMs: number;
    reportingCompleted: boolean;
    userId: string | null;
  },
  session: PlexPlaybackSession,
  context: ObserveContext,
) {
  const { serverMachineId, userId, now } = context;
  const completed = session.state === "stopped";
  const advance = playbackAdvance({
    previousAt: previous.lastSeenAt,
    observedAt: now,
    previousProgressMs: previous.lastProgressMs,
    progressMs: session.progressMs,
    previousState: previous.state,
    state: session.state,
  });
  const nextMaxProgress = Math.max(previous.maxProgressMs, session.progressMs);
  const nextUserId = previous.userId === userId ? userId : null;
  const isReportingCompleted =
    previous.reportingCompleted ||
    (playbackCompleted(nextMaxProgress, session.durationMs) &&
      !(await hasPriorCompletedViewing(tx, {
        serverMachineId,
        serverAccountId: session.serverAccountId,
        userId: nextUserId,
        ratingKey: session.ratingKey,
        startedAt: previous.startedAt,
        startProgressMs: Math.max(
          0,
          nextMaxProgress - (previous.watchedMs + advance),
        ),
        excludeId: previous.id,
      })));
  await tx.playbackSession.update({
    where: { id: previous.id },
    data: {
      // A session spanning a profile reassignment has no single verified
      // viewer. Keep it owner-only, including on subsequent samples.
      userId: nextUserId,
      state: session.state,
      stoppedAt: completed ? now : null,
      decision: session.decision,
      lastSeenAt: now,
      lastProgressMs: session.progressMs,
      maxProgressMs: nextMaxProgress,
      watchedMs: { increment: advance },
      durationMs: session.durationMs,
      reportingCompleted: isReportingCompleted,
      ...(advance > 0 && previous.watchedMs + advance >= MINIMUM_PLAY_MS
        ? { meaningfulProgressAt: now }
        : {}),
    },
  });
  if (completed && isReportingCompleted)
    await syncCompletedPlaybackSummary(tx, {
      serverMachineId,
      ratingKey: session.ratingKey,
      userId: nextUserId,
      watchedAt: now,
    });
  return { id: previous.id, completed, changed: false };
}

async function observeSession(
  tx: Prisma.TransactionClient,
  session: PlexPlaybackSession,
  context: ObserveContext,
) {
  const { serverMachineId, userId, now } = context;
  const completed = session.state === "stopped";
  const identity = {
    source: "plex",
    sourceInstanceId: serverMachineId,
    sourceSessionId: session.sessionId,
  };
  const prior = await tx.playbackSessionIdentity.findUnique({
    where: { source_sourceInstanceId_sourceSessionId: identity },
    include: { session: true },
  });
  let use: ReturnType<typeof playbackIdentityUse> = "new";
  if (prior !== null) {
    const previous = prior.session;
    // Late/retried samples cannot change or replace a newer observation.
    if (previous.lastSeenAt >= now)
      return { id: previous.id, completed: false, changed: false };
    use = playbackIdentityUse(previous, session);
    if (use === "ended")
      return { id: previous.id, completed: false, changed: false };
    if (use === "same")
      return updateExistingSession(tx, previous, session, context);
  }
  const resumable =
    use === "changed" ? null : await findResumableSession(tx, session, context);
  if (resumable !== null) {
    await tx.playbackSessionIdentity.upsert({
      where: { source_sourceInstanceId_sourceSessionId: identity },
      create: { ...identity, sessionId: resumable.id },
      update: { sessionId: resumable.id },
    });
    return updateExistingSession(tx, resumable, session, context);
  }
  const reportingCompleted =
    playbackCompleted(session.progressMs, session.durationMs) &&
    !(await hasPriorCompletedViewing(tx, {
      serverMachineId,
      serverAccountId: session.serverAccountId,
      userId,
      ratingKey: session.ratingKey,
      startedAt: now,
      startProgressMs: session.progressMs,
    }));
  const row = await tx.playbackSession.create({
    data: {
      ...snapshot(session, reportingCompleted),
      serverMachineId,
      userId,
      startedAt: now,
      lastSeenAt: now,
      stoppedAt: completed ? now : null,
      source: "plex",
    },
  });
  // A reused id moves to the new session. The earlier session keeps its own
  // account, title and progress, can no longer be updated, and closes in this
  // run because it is no longer observed.
  await tx.playbackSessionIdentity.upsert({
    where: { source_sourceInstanceId_sourceSessionId: identity },
    create: { ...identity, sessionId: row.id },
    update: { sessionId: row.id },
  });
  if (completed && row.reportingCompleted)
    await syncCompletedPlaybackSummary(tx, {
      serverMachineId,
      ratingKey: session.ratingKey,
      userId,
      watchedAt: now,
    });
  return { id: row.id, completed, changed: use === "changed" };
}

function snapshot(session: PlexPlaybackSession, reportingCompleted: boolean) {
  return {
    serverAccountId: session.serverAccountId,
    ratingKey: session.ratingKey,
    title: session.title,
    seriesTitle: session.seriesTitle,
    mediaType: session.mediaType,
    platform: session.platform,
    playerId: session.playerId,
    decision: session.decision,
    durationMs: session.durationMs,
    maxProgressMs: session.progressMs,
    lastProgressMs: session.progressMs,
    reportingCompleted,
    state: session.state,
  };
}
