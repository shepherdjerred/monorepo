/** Retained scheduled Activity commands complete without effects. */
export function temporalWorkRetired(kind: string): boolean {
  return (
    kind === "bucks-reconciliation" ||
    kind === "weekly-bucks-leaderboard" ||
    kind === "mvp-tally-refresh"
  );
}
