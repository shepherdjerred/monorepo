import { proxyActivities } from "@temporalio/workflow";
import type { FinanceActivities } from "#activities/finance/index.ts";
import {
  FINANCE_NON_RETRYABLE_ERROR_TYPES,
  type MailboxSafetySweepInput,
  type MailboxSafetySweepResult,
} from "#shared/finance/contracts.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const DEFAULT_MAX_BATCHES = 10;
const DEFAULT_BATCH_LIMIT = 100;

const { pollMailboxSinceCursor, runDailyEnrichment } =
  proxyActivities<FinanceActivities>({
    taskQueue: TASK_QUEUES.FINANCE,
    startToCloseTimeout: "5 minutes",
    heartbeatTimeout: "1 minute",
    retry: {
      maximumAttempts: 3,
      initialInterval: "15 seconds",
      backoffCoefficient: 2,
      maximumInterval: "2 minutes",
      nonRetryableErrorTypes: [...FINANCE_NON_RETRYABLE_ERROR_TYPES],
    },
  });

/**
 * Periodic cursor reconciliation sweep for finance-relevant mailbox events.
 * Scheduled via Temporal declarative Schedules (never in-process timers).
 * Drains up to `maxBatches` monotonically advancing `eventSeq` pages and
 * triggers enrichment if any finance-relevant events were ingested.
 */
export async function mailboxSafetySweepWorkflow(
  input: MailboxSafetySweepInput = {},
): Promise<MailboxSafetySweepResult> {
  const startedAt = new Date().toISOString();
  const maxBatches = Math.max(1, input.maxBatches ?? DEFAULT_MAX_BATCHES);
  const batchLimit = Math.max(1, input.batchLimit ?? DEFAULT_BATCH_LIMIT);

  let cursor = input.cursorEventSeq ?? 0;
  const initialCursor = cursor;
  let batchesProcessed = 0;
  let totalMessagesFetched = 0;
  let totalFinanceRelevant = 0;
  let totalIngested = 0;

  for (let batch = 0; batch < maxBatches; batch += 1) {
    const page = await pollMailboxSinceCursor({
      cursorEventSeq: cursor,
      limit: batchLimit,
    });
    batchesProcessed += 1;
    totalMessagesFetched += page.messagesFetched;
    totalFinanceRelevant += page.financeRelevantCount;
    totalIngested += page.ingestedCount;

    const advanced = page.nextCursor > cursor;
    cursor = Math.max(cursor, page.nextCursor);

    if (!advanced || !page.hasMore) {
      break;
    }
  }

  let enrichmentTriggered = false;
  if (totalIngested > 0) {
    await runDailyEnrichment({
      sinceIso: startedAt,
      mailboxCursor: cursor,
    });
    enrichmentTriggered = true;
  }

  const completedAt = new Date().toISOString();
  return {
    startedAt,
    completedAt,
    batchesProcessed,
    initialCursor,
    finalCursor: cursor,
    totalMessagesFetched,
    totalFinanceRelevant,
    totalIngested,
    enrichmentTriggered,
  };
}
