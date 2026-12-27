import { proxyActivities } from "@temporalio/workflow";
import type { FinanceActivities } from "#activities/finance/index.ts";
import {
  FINANCE_NON_RETRYABLE_ERROR_TYPES,
  type FinanceDailyPipelineInput,
  type FinanceDailyPipelineResult,
} from "#shared/finance/contracts.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const { triggerConnectorSync, runDailyEnrichment } =
  proxyActivities<FinanceActivities>({
    taskQueue: TASK_QUEUES.FINANCE,
    startToCloseTimeout: "15 minutes",
    heartbeatTimeout: "2 minutes",
    retry: {
      maximumAttempts: 3,
      initialInterval: "30 seconds",
      backoffCoefficient: 2,
      maximumInterval: "5 minutes",
      nonRetryableErrorTypes: [...FINANCE_NON_RETRYABLE_ERROR_TYPES],
    },
  });

const { pollMailboxSinceCursor, verifyAdapterHealth } =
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
 * Deterministic daily personal finance pipeline:
 * 1. Trigger Tier 1–4 connector syncs (SimpleFIN, SnapTrade, Teller, Robinhood Gold, Costco, Fidelity, Yahoo EOD)
 * 2. Poll new finance-relevant emails from `packages/mailbox` via monotonic `eventSeq`
 * 3. Run daily enrichment and Tier 1–3 categorization
 * 4. Verify adapter health (drift/auth) and produce digest summary
 */
export async function financeDailyPipelineWorkflow(
  input: FinanceDailyPipelineInput = {},
): Promise<FinanceDailyPipelineResult> {
  const startedAt = new Date().toISOString();

  const sync = await triggerConnectorSync({
    ...(input.connectors === undefined ? {} : { connectors: input.connectors }),
    forceFullSync: input.forceFullSync ?? false,
  });

  const mailbox = await pollMailboxSinceCursor(
    input.initialMailboxCursor === undefined
      ? {}
      : { cursorEventSeq: input.initialMailboxCursor },
  );

  const enrichment = await runDailyEnrichment({
    sinceIso: startedAt,
    connectorSyncRunId: sync.runId,
    mailboxCursor: mailbox.nextCursor,
  });

  const health = await verifyAdapterHealth({
    syncResult: sync,
  });

  const completedAt = new Date().toISOString();
  return {
    startedAt,
    completedAt,
    sync,
    mailbox,
    enrichment,
    health,
  };
}
