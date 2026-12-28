export const MINIMUM_PLAY_MS = 120_000;
export const COMPLETION_PERCENT = 85;

export function playbackCompleted(
  progressMs: number,
  durationMs: number,
): boolean {
  return durationMs > 0 && progressMs / durationMs >= COMPLETION_PERCENT / 100;
}

/** Seeking, pauses, missed samples and retries must not manufacture watching time. */
export function playbackAdvance(input: {
  previousAt: Date;
  observedAt: Date;
  previousProgressMs: number;
  progressMs: number;
  previousState: string;
  state: string;
}): number {
  const elapsed = input.observedAt.getTime() - input.previousAt.getTime();
  if (
    elapsed <= 0 ||
    elapsed > 120_000 ||
    input.previousState !== "playing" ||
    input.state !== "playing"
  )
    return 0;
  const progress = input.progressMs - input.previousProgressMs;
  return progress <= 0 || progress > elapsed * 1.5 + 2000
    ? 0
    : Math.min(elapsed, progress);
}

export type PlaybackRejection =
  | "duplicate"
  | "unparseable"
  | "viewer_or_player_changed";

export const PLAYBACK_HOLD_REASONS = [
  "outage",
  "duplicate",
  "unparseable",
  "viewer_or_player_changed",
] as const;
type PlaybackHoldReason = (typeof PLAYBACK_HOLD_REASONS)[number];

export const PLAYBACK_HOLD_RESET_KIND = "playback_hold_reset";
const PLAYBACK_RESUME_GAP_MS = 15 * 60_000;
const RESUME_REWIND_MAX_MS = 2 * 60_000;

/** Whether a later playback segment continues the same viewing after a brief
 * interruption or player switch rather than starting a fresh watch. */
export function playbackContinuesViewing(
  previous: {
    serverAccountId: string;
    ratingKey: string;
    userId: string | null;
    stoppedAt: Date | null;
    lastSeenAt: Date;
    lastProgressMs: number;
    maxProgressMs: number;
  },
  next: {
    serverAccountId: string;
    ratingKey: string;
    userId: string | null;
    startedAt: Date;
    startProgressMs: number;
  },
): boolean {
  if (
    previous.serverAccountId !== next.serverAccountId ||
    previous.ratingKey !== next.ratingKey ||
    previous.userId !== next.userId
  )
    return false;
  const endedAt = previous.stoppedAt ?? previous.lastSeenAt;
  const gapMs = next.startedAt.getTime() - endedAt.getTime();
  if (gapMs < 0 || gapMs > PLAYBACK_RESUME_GAP_MS) return false;
  const anchor =
    previous.lastProgressMs > 0
      ? previous.lastProgressMs
      : previous.maxProgressMs;
  if (anchor <= 0) return false;
  const rewindTolerance = Math.min(
    RESUME_REWIND_MAX_MS,
    Math.floor(anchor * 0.25),
  );
  return next.startProgressMs >= anchor - rewindTolerance;
}

/** Whether any prior segment in the same continuous viewing already completed. */
export function playbackPriorCompletedViewing(
  recent: readonly {
    serverAccountId: string;
    ratingKey: string;
    userId: string | null;
    startedAt: Date;
    stoppedAt: Date | null;
    lastSeenAt: Date;
    lastProgressMs: number;
    maxProgressMs: number;
    watchedMs: number;
    reportingCompleted: boolean;
  }[],
  target: {
    serverAccountId: string;
    ratingKey: string;
    userId: string | null;
    startedAt: Date;
    startProgressMs: number;
  },
): boolean {
  let cursor = target;
  for (const row of recent) {
    if (!playbackContinuesViewing(row, cursor)) continue;
    if (row.reportingCompleted) return true;
    cursor = {
      ...cursor,
      startedAt: row.startedAt,
      startProgressMs: Math.max(0, row.maxProgressMs - row.watchedMs),
    };
  }
  return false;
}

/** Plex can keep one session id on a client after its title ends, so the id
 * alone never proves that two samples belong to the same play. */
export function playbackIdentityUse(
  previous: {
    serverAccountId: string;
    playerId: string;
    ratingKey: string;
    state: string;
  },
  session: {
    serverAccountId: string;
    playerId: string;
    ratingKey: string;
    state: string;
  },
): "same" | "ended" | "new" | "changed" {
  const ended = previous.state === "stopped";
  const sameViewer =
    previous.serverAccountId === session.serverAccountId &&
    previous.playerId === session.playerId;
  // A new play too, but expiry waits as for a rejection. A play counts only after
  // two minutes of its own, so constant changes could hide someone watching.
  if (!sameViewer && !ended) return "changed";
  if (!sameViewer || previous.ratingKey !== session.ratingKey) return "new";
  if (!ended) return "same";
  // A repeated stop is the same ended play; anything else is a later play.
  return session.state === "stopped" ? "ended" : "new";
}

/** Ten runs of the one-minute schedule. A worker rollout or a few failed runs
 * fit inside it, and it stays below retention's 15-minute watch-state limit. */
export const PLAYBACK_COLLECTION_FRESH_MS = 10 * 60_000;

/** Viewing missed while collection was interrupted is never recovered, so a
 * good run cannot show that nobody watched. Seven days, the same as the Leaving
 * Soon period, gives a viewer time to play the title again and be recorded. */
export const PLAYBACK_INTERRUPTION_HOLD_MS = 7 * 86_400_000;

type PlaybackEvidence = {
  observedAt: Date | null;
  rejectedAt: Date | null;
  resumedAt: Date | null;
};

function within(at: Date | null, limit: number, now: Date) {
  return at !== null && now.getTime() - at.getTime() <= limit;
}

/** Why a successful run resets `resumedAt` (starting or extending the 7-day
 * hold), or null. A collector that never observed anything is measured from its start. */
export function playbackHoldResetReason(
  previous: {
    collectionStartedAt: Date;
    observedAt: Date | null;
    rejectedAt: Date | null;
  },
  rejections: readonly PlaybackRejection[],
  now: Date,
): PlaybackHoldReason | null {
  const last = previous.observedAt ?? previous.collectionStartedAt;
  if (!within(last, PLAYBACK_COLLECTION_FRESH_MS, now)) return "outage";
  if (
    rejections.length > 0 &&
    within(previous.rejectedAt, PLAYBACK_COLLECTION_FRESH_MS, now)
  )
    return rejections[0] ?? "duplicate";
  return null;
}

/** Whether a successful run follows an outage or continues a run of rejections.
 * A collector that never observed anything is measured from its start. */
export function playbackCollectionInterrupted(
  previous: {
    collectionStartedAt: Date;
    observedAt: Date | null;
    rejectedAt: Date | null;
  },
  rejected: boolean,
  now: Date,
): boolean {
  return (
    playbackHoldResetReason(previous, rejected ? ["duplicate"] : [], now) !==
    null
  );
}

/** Extracts `holdStartedAt` from a `playback_hold_reset` payload when it
 * matches the collector's current `resumedAt`. */
export function parsePlaybackHoldStartedAt(
  payload: unknown,
  expectedResumedAt: Date | null,
): Date | null {
  if (
    expectedResumedAt === null ||
    typeof payload !== "object" ||
    payload === null
  )
    return null;
  const fields = new Map<string, unknown>(Object.entries(payload));
  const resumedRaw = fields.get("resumedAt");
  const startedRaw = fields.get("holdStartedAt");
  if (typeof resumedRaw !== "string" || typeof startedRaw !== "string")
    return null;
  const resumedAt = new Date(resumedRaw);
  const holdStartedAt = new Date(startedRaw);
  if (
    Number.isNaN(resumedAt.getTime()) ||
    Number.isNaN(holdStartedAt.getTime()) ||
    resumedAt.getTime() !== expectedResumedAt.getTime()
  )
    return null;
  return holdStartedAt;
}

function effectiveResumedStart(
  resumedAt: Date | null,
  holdStartedAt: Date | null,
): Date | null {
  if (resumedAt === null) return null;
  return holdStartedAt !== null && holdStartedAt <= resumedAt
    ? holdStartedAt
    : resumedAt;
}

/** When the continuous lost-interest hold began across back-to-back resets. */
export function playbackNextHoldStartedAt(
  previous: {
    collectionStartedAt: Date;
    observedAt: Date | null;
    rejectedAt: Date | null;
    resumedAt: Date | null;
  },
  priorHoldStartedAt: Date | null,
  now: Date,
): Date {
  const last = previous.observedAt ?? previous.collectionStartedAt;
  const outage = !within(last, PLAYBACK_COLLECTION_FRESH_MS, now);
  const baseStart = effectiveResumedStart(
    previous.resumedAt,
    priorHoldStartedAt,
  );
  if (baseStart !== null && previous.resumedAt !== null) {
    const holdExpires =
      previous.resumedAt.getTime() + PLAYBACK_INTERRUPTION_HOLD_MS;
    const checkAt = outage
      ? last.getTime() + PLAYBACK_COLLECTION_FRESH_MS
      : now.getTime();
    if (checkAt <= holdExpires) return baseStart;
  }
  if (outage) return last;
  return previous.rejectedAt !== null && previous.rejectedAt <= now
    ? previous.rejectedAt
    : now;
}

/** Why missing progress cannot be read as "nobody is watching", or null. */
export function playbackCollectionGap(
  collector: PlaybackEvidence,
  now: Date,
): "stale" | "rejected" | "resumed" | null {
  if (!within(collector.observedAt, PLAYBACK_COLLECTION_FRESH_MS, now))
    return "stale";
  if (within(collector.rejectedAt, PLAYBACK_COLLECTION_FRESH_MS, now))
    return "rejected";
  return within(collector.resumedAt, PLAYBACK_INTERRUPTION_HOLD_MS, now)
    ? "resumed"
    : null;
}

/** Seconds lost-interest evaluation has been continuously held, or 0 when clear. */
export function playbackHoldDurationSeconds(
  collector: PlaybackEvidence & { collectionStartedAt: Date | null },
  holdStartedAt: Date | null,
  now: Date,
): number {
  if (collector.collectionStartedAt === null) return 0;
  const gap = playbackCollectionGap(collector, now);
  if (gap === null) return 0;
  const resumedStart = effectiveResumedStart(
    collector.resumedAt,
    holdStartedAt,
  );
  let since: Date;
  if (gap === "stale") {
    const staleSince = collector.observedAt ?? collector.collectionStartedAt;
    const wasHeld =
      resumedStart !== null &&
      collector.resumedAt !== null &&
      staleSince.getTime() + PLAYBACK_COLLECTION_FRESH_MS <=
        collector.resumedAt.getTime() + PLAYBACK_INTERRUPTION_HOLD_MS;
    since = wasHeld && resumedStart < staleSince ? resumedStart : staleSince;
  } else if (gap === "rejected") {
    const rejectedSince = collector.rejectedAt ?? now;
    const resumedActive =
      resumedStart !== null &&
      within(collector.resumedAt, PLAYBACK_INTERRUPTION_HOLD_MS, now);
    since =
      resumedActive && resumedStart < rejectedSince
        ? resumedStart
        : rejectedSince;
  } else {
    since = resumedStart ?? now;
  }
  return Math.max(0, (now.getTime() - since.getTime()) / 1000);
}

/** When the hold ends if nothing else interrupts collection. Null when there is
 * no hold, or while collection is stale and the end cannot be known. */
export function playbackHoldUntil(
  collector: PlaybackEvidence,
  now: Date,
): Date | null {
  const gap = playbackCollectionGap(collector, now);
  if (gap === null || gap === "stale") return null;
  return new Date(
    Math.max(
      collector.rejectedAt === null
        ? 0
        : collector.rejectedAt.getTime() + PLAYBACK_COLLECTION_FRESH_MS,
      collector.resumedAt === null
        ? 0
        : collector.resumedAt.getTime() + PLAYBACK_INTERRUPTION_HOLD_MS,
    ),
  );
}
