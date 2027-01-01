import { z } from "zod";
import { withActivityHeartbeat } from "#activities/activity-heartbeat.ts";

const Count = z.number().int().nonnegative();

export const GroomingBatchSchema = z.object({
  enrichedAt: z.string(),
  transactionsProcessed: Count,
  tier1Categorized: Count,
  tier2Categorized: Count,
  tier3Categorized: Count,
  autoApproved: Count,
  awaitingReview: Count,
  uncategorizedRemaining: Count,
  remaining: Count,
  /** Another run was grooming, so this batch did nothing. */
  alreadyRunning: z.boolean().optional(),
  model: z.object({
    configured: z.boolean(),
    calls: Count,
    costUsd: z.number().nonnegative(),
    stopped: z.boolean(),
    failures: z.record(z.string(), Count),
  }),
});
type GroomingBatch = z.infer<typeof GroomingBatchSchema>;

/** What earlier batches used, so that a run's limits hold across all of them. */
type ModelSpend = Pick<GroomingBatch["model"], "calls" | "costUsd">;

/**
 * Leaves room in the activity's 15 minutes for the batch in progress, which
 * `REQUEST_TIMEOUT_MS` ends within five.
 */
const BUDGET_MS = 10 * 60_000;
const HEARTBEAT_MS = 30_000;

/** Counts add up over batches; what is left is whatever the last one says. */
function addBatch(
  total: GroomingBatch | undefined,
  batch: GroomingBatch,
): GroomingBatch {
  if (total === undefined) return batch;
  const failures = { ...total.model.failures };
  for (const [kind, count] of Object.entries(batch.model.failures)) {
    failures[kind] = (failures[kind] ?? 0) + count;
  }
  return {
    ...batch,
    transactionsProcessed: total.transactionsProcessed,
    tier1Categorized: total.tier1Categorized + batch.tier1Categorized,
    tier2Categorized: total.tier2Categorized + batch.tier2Categorized,
    tier3Categorized: total.tier3Categorized + batch.tier3Categorized,
    autoApproved: total.autoApproved + batch.autoApproved,
    model: {
      configured: batch.model.configured,
      calls: total.model.calls + batch.model.calls,
      costUsd: total.model.costUsd + batch.model.costUsd,
      stopped: batch.model.stopped,
      failures,
    },
  };
}

/**
 * Grooms the review queue batch by batch. Finance saves each batch, so a retry
 * or the next run carries on from there.
 */
export async function groomInBatches(
  requestBatch: (spent: ModelSpend) => Promise<GroomingBatch>,
  heartbeat: () => void,
): Promise<GroomingBatch> {
  const stopAt = Date.now() + BUDGET_MS;
  return await withActivityHeartbeat(
    {
      intervalMs: HEARTBEAT_MS,
      immediate: true,
      heartbeat,
    },
    async () => {
      let total: GroomingBatch | undefined;
      for (;;) {
        const batch = await requestBatch({
          calls: total?.model.calls ?? 0,
          costUsd: total?.model.costUsd ?? 0,
        });
        total = addBatch(total, batch);
        const { stopped } = batch.model;
        if (stopped || batch.remaining === 0 || Date.now() >= stopAt) {
          return total;
        }
      }
    },
  );
}
