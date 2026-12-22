import type { Prisma, WatchState } from "#generated/prisma/client.ts";
import { RETENTION_DEFAULTS } from "#domain/retention.ts";
import { nextNativeCompletionWindow } from "#domain/household/completion.ts";
import { watchBindingAuthorityKey } from "#infrastructure/plex-binding/store.ts";
import { recordLiveWatchSummary } from "#infrastructure/watch-history/summary.ts";
import type { WatchAuthority } from "./authority.ts";

/** Computes whether an observed watch state represents a new completion or rewatch. */
export function newCompletionDelta(
  prior: { watched: boolean; viewCount: number | null } | null,
  incoming: { watched: boolean; viewCount: number | null },
): { delta: number; firstCompletion: boolean } {
  if (!incoming.watched) return { delta: 0, firstCompletion: false };
  if (prior === null || !prior.watched)
    return { delta: 1, firstCompletion: true };
  if (
    prior.viewCount !== null &&
    incoming.viewCount !== null &&
    incoming.viewCount > prior.viewCount
  )
    return {
      delta: incoming.viewCount - prior.viewCount,
      firstCompletion: false,
    };
  return { delta: 0, firstCompletion: false };
}

/** Records a live UserWatchSummary increment only on a new completion or viewCount increase. */
export async function recordLiveWatchCompletionIfNew(
  tx: Prisma.TransactionClient,
  input: {
    prior: { watched: boolean; viewCount: number | null } | null;
    userId: string;
    mediaId: string;
    outcome: {
      viewCount?: number | null;
      lastViewedAt?: Date | null;
    };
    observedAt: Date;
  },
): Promise<boolean> {
  const completion = newCompletionDelta(input.prior, {
    watched: true,
    viewCount: input.outcome.viewCount ?? null,
  });
  if (completion.delta <= 0) return false;
  return recordLiveWatchSummary(tx, {
    userId: input.userId,
    mediaId: input.mediaId,
    watchedAt: input.outcome.lastViewedAt ?? input.observedAt,
    watchCountDelta: completion.delta,
    newEpisodeCompletion: completion.firstCompletion,
    source: "plex",
  });
}

/** Build persisted WatchState fields including native rewatch completion window. */
export function buildWatchStateFields(input: {
  prior: WatchState | null;
  binding: NonNullable<WatchAuthority["binding"]>;
  serverAccountId: string | null;
  watched: boolean;
  viewCount: number | null;
  observedAt: Date;
  revision: bigint;
  settledRevision: bigint;
}) {
  const { prior, binding } = input;
  const bindingAuthority = watchBindingAuthorityKey({
    ratingKey: binding.binding.ratingKey,
    sectionKey: binding.binding.sectionKey,
    assetId: binding.binding.assetId,
    partKey: binding.binding.partKey,
    filePath: binding.binding.filePath,
    serverAccountId: input.serverAccountId,
  });
  const priorWindow =
    prior?.completionPreviousObservedAt != null &&
    prior.completionObservedAt != null
      ? {
          previousObservedAt: prior.completionPreviousObservedAt.getTime(),
          completedObservedAt: prior.completionObservedAt.getTime(),
        }
      : null;
  const window = binding.quarantined
    ? null
    : nextNativeCompletionWindow({
        current: {
          watched: input.watched,
          viewCount: input.viewCount,
          observedAt: input.observedAt.getTime(),
        },
        previous:
          prior === null
            ? null
            : {
                watched: prior.watched,
                viewCount: prior.viewCount,
                observedAt: prior.observedAt.getTime(),
                window: priorWindow,
              },
        sameAuthority:
          prior?.source === "plex_current" &&
          prior.bindingAuthority === bindingAuthority,
        previousSettled:
          prior?.settledRevision != null &&
          prior.settledRevision === input.settledRevision,
        now: Date.now(),
        maximumAgeMs: RETENTION_DEFAULTS.maximumWatchAgeMs,
      });
  return {
    watched: input.watched,
    observedAt: input.observedAt,
    source: "plex_current",
    viewCount: input.viewCount,
    completionPreviousObservedAt:
      window === null ? null : new Date(window.previousObservedAt),
    completionObservedAt:
      window === null ? null : new Date(window.completedObservedAt),
    bindingAuthority,
    settledRevision: input.revision,
  };
}
