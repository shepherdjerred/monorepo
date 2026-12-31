/**
 * How many questions are left, as one number.
 *
 * `explore.status` has always returned this and the page has never shown it,
 * so the only way to discover the limit was to hit it mid-thought. There are
 * seven windows across two scopes, and listing them is worse than saying
 * nothing — only the one about to stop you is worth a line, and that is
 * whichever has the fewest left. Hidden until a window is actually being
 * consumed, because a full allowance is noise.
 */
export function ExploreQuota(props: {
  quota: { window: string; remaining: number; limit: number }[];
}) {
  const binding = props.quota
    .filter((snapshot) => snapshot.remaining < snapshot.limit)
    .reduce<(typeof props.quota)[number] | null>(
      (tightest, snapshot) =>
        tightest === null || snapshot.remaining < tightest.remaining
          ? snapshot
          : tightest,
      null,
    );
  if (binding === null) {
    return null;
  }
  return (
    <p className="pt-1 text-right text-xs text-muted-foreground">
      {binding.remaining.toString()} of {binding.limit.toString()} questions
      left this {binding.window}
    </p>
  );
}
