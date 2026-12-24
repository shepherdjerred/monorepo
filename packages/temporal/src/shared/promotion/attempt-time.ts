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
