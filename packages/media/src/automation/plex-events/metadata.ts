import type { PlexClient } from "#integrations/plex.ts";
import type { PlexExecution } from "#shared/plex-events/contract.ts";
import { assertWatchActive } from "./execution.ts";

export type ObservedWatchValue = {
  watched: boolean;
  viewCount: number | null;
  lastViewedAt?: Date;
};

/** Observe watch state directly from Plex for the bound ratingKey. */
export async function observeAssociatedWatchValue(
  context: { plex: PlexClient; execution: PlexExecution },
  binding: { ratingKey: string; partKey?: string | null },
): Promise<ObservedWatchValue | null> {
  assertWatchActive(context.execution);
  const observed = await context.plex.observeWatch(
    binding.ratingKey,
    context.execution.signal,
  );
  assertWatchActive(context.execution);
  if (observed.item.ratingKey !== binding.ratingKey) return null;
  if (binding.partKey != null && observed.item.Media !== undefined) {
    const parts = observed.item.Media.flatMap((media) => media.Part);
    if (!parts.some((part) => String(part.id) === binding.partKey)) return null;
  }
  return {
    watched: observed.watched,
    viewCount: observed.item.viewCount ?? null,
    ...(observed.item.lastViewedAt === undefined
      ? {}
      : { lastViewedAt: new Date(observed.item.lastViewedAt * 1000) }),
  };
}
