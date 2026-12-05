import { runDurableCompetitionUpdates } from "#src/league/tasks/competition/durable-announcements.ts";

/**
 * Dispatch per-competition scheduled leaderboard updates.
 *
 * Invoked by the Temporal-owned minute schedule. For every competition whose
 * `nextScheduledUpdateAt` is at or before now (or null, as a self-heal path),
 * this mints a durable product-announcement intent and advances the row's
 * next-fire timestamp in the same transaction.
 */
export async function runScheduledCompetitionUpdates(): Promise<{
  succeeded: number;
  failed: number;
}> {
  return await runDurableCompetitionUpdates();
}
