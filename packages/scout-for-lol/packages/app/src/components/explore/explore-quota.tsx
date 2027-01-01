import { useNow } from "#src/hooks/use-now.ts";

type QuotaWindow = {
  readonly window: string;
  readonly remaining: number;
  readonly limit: number;
  readonly resetsAt: string;
};

type Spending = {
  readonly userRemainingMicros: number;
  readonly globalRemainingMicros: number;
  readonly resetsAt: string;
};

/**
 * How many questions are left, as one number, or when there will be more.
 *
 * There are seven windows across two scopes; only the one about to stop the
 * reader is worth a line, and that is whichever has the fewest left. Hidden
 * until a window is actually being used.
 */
export function ExploreQuota(props: {
  readonly quota: readonly QuotaWindow[];
  readonly spending?: Spending | undefined;
}) {
  const now = useNow(30_000);
  const reset = spentUntil(props.quota, props.spending, now);
  if (reset !== null) {
    return (
      <p
        role="status"
        className="pt-2 pr-6 text-right text-sm font-semibold text-scout-ink"
      >
        No questions left · Resets {resetTime(reset, now)}
      </p>
    );
  }
  const binding = props.quota
    .filter(
      (snapshot) =>
        snapshot.remaining > 0 && snapshot.remaining < snapshot.limit,
    )
    .reduce<QuotaWindow | null>(
      (tightest, snapshot) =>
        tightest === null || snapshot.remaining < tightest.remaining
          ? snapshot
          : tightest,
      null,
    );
  if (binding === null) return null;
  return (
    <p className="pt-2 pr-6 text-right text-sm text-scout-subtle">
      {binding.remaining.toString()} of {binding.limit.toString()} questions
      left this {binding.window}
    </p>
  );
}

/** When the last of the used-up allowances comes back, or null if none is. */
function spentUntil(
  quota: readonly QuotaWindow[],
  spending: Spending | undefined,
  now: number,
): number | null {
  const spent = quota.filter((snapshot) => snapshot.remaining === 0);
  const resets = spent.map((snapshot) => Date.parse(snapshot.resetsAt));
  if (
    spending !== undefined &&
    Math.min(spending.userRemainingMicros, spending.globalRemainingMicros) <= 0
  )
    resets.push(Date.parse(spending.resetsAt));
  // An allowance whose reset has passed is back, whatever was last fetched.
  const latest = Math.max(...resets.filter((reset) => reset > now), 0);
  return latest === 0 ? null : latest;
}

function resetTime(reset: number, now: number): string {
  const date = new Date(reset);
  const time = date.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
  if (date.toDateString() === new Date(now).toDateString()) return `at ${time}`;
  const day = date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
  return `${day} at ${time}`;
}
