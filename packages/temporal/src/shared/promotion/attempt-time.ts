/** An expired action keeps its own time, so settling it never adds a wait. */
export function promotionAttemptAt(attempt: {
  status: string;
  attemptedAt: string;
  settledAt: string | null;
}): number {
  return Date.parse(
    attempt.status === "unconfirmed"
      ? attempt.attemptedAt
      : (attempt.settledAt ?? attempt.attemptedAt),
  );
}

const REDDIT_FILTER_REST_MS = 7 * 86_400_000;

/** Reddit filters single posts, so a filtered community rests for a week. */
export function promotionFilterHold(
  targetId: string,
  filtered: {
    attemptedAt: string;
    moderation?: { observedAt: string } | undefined;
  },
): string | null {
  if (!targetId.startsWith("reddit-"))
    return "Publication was filtered; review the removal before resuming";
  const until =
    Date.parse(filtered.moderation?.observedAt ?? filtered.attemptedAt) +
    REDDIT_FILTER_REST_MS;
  return until <= Date.now()
    ? null
    : `Reddit removed the last post here. Next try after ${new Date(until).toISOString()}`;
}
