import type { WatchState } from "#generated/prisma/client.ts";
import { RETENTION_DEFAULTS } from "#domain/retention.ts";
import { nextNativeCompletionWindow } from "#domain/household/completion.ts";
import { watchBindingAuthorityKey } from "#infrastructure/plex-binding/store.ts";
import type { WatchAuthority } from "./authority.ts";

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
