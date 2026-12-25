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

export type PlaybackRejection = "duplicate" | "viewer_or_player_changed";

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
): "same" | "ended" | "new" | "rejected" {
  const ended = previous.state === "stopped";
  const sameViewer =
    previous.serverAccountId === session.serverAccountId &&
    previous.playerId === session.playerId;
  // Two viewers cannot share an open session. The caller closes the old one, so
  // the next sample starts a separate session for the viewer Plex then reports.
  if (!sameViewer && !ended) return "rejected";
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
  const last = previous.observedAt ?? previous.collectionStartedAt;
  return (
    !within(last, PLAYBACK_COLLECTION_FRESH_MS, now) ||
    (rejected && within(previous.rejectedAt, PLAYBACK_COLLECTION_FRESH_MS, now))
  );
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
