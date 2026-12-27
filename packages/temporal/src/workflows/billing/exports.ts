import { proxyActivities } from "@temporalio/workflow";
import { runExternalAccountMonitoring } from "./external-account-monitoring.ts";
import type { financeActivities } from "#activities/finance/index.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import {
  llmLedgerWorkflows,
  runLlmBilledCostReconciliation,
} from "#workflows/llm-billed-cost.ts";
import { runMonarchExportWorkflow } from "#workflows/monarch/monarch-export-workflow.ts";

type FinanceActivities = typeof financeActivities;
const NON_RETRYABLE = ["ConnectorAuthError", "ConnectorDriftError"];
const financeLong = proxyActivities<FinanceActivities>({
  taskQueue: TASK_QUEUES.FINANCE,
  startToCloseTimeout: "15 minutes",
  heartbeatTimeout: "2 minutes",
  retry: {
    maximumAttempts: 3,
    initialInterval: "30 seconds",
    backoffCoefficient: 2,
    maximumInterval: "5 minutes",
    nonRetryableErrorTypes: NON_RETRYABLE,
  },
});
const financeShort = proxyActivities<FinanceActivities>({
  taskQueue: TASK_QUEUES.FINANCE,
  startToCloseTimeout: "5 minutes",
  heartbeatTimeout: "1 minute",
  retry: {
    maximumAttempts: 3,
    initialInterval: "15 seconds",
    backoffCoefficient: 2,
    maximumInterval: "2 minutes",
    nonRetryableErrorTypes: NON_RETRYABLE,
  },
});

async function drainMailboxPages(
  initialCursor: number,
  maxBatches: number,
  batchLimit?: number,
) {
  let cursor = initialCursor;
  let batchesProcessed = 0;
  let messagesFetched = 0;
  let financeRelevantCount = 0;
  let ingestedCount = 0;
  let hasMore = false;
  for (let i = 0; i < maxBatches; i += 1) {
    const page = await financeShort.pollMailboxSinceCursor({
      cursorEventSeq: cursor,
      ...(batchLimit === undefined ? {} : { limit: batchLimit }),
    });
    batchesProcessed += 1;
    messagesFetched += page.messagesFetched;
    financeRelevantCount += page.financeRelevantCount;
    ingestedCount += page.ingestedCount;
    hasMore = page.hasMore;
    const advanced = page.nextCursor > cursor;
    cursor = Math.max(cursor, page.nextCursor);
    if (!advanced || !page.hasMore) break;
  }
  return {
    batchesProcessed,
    mailbox: {
      previousCursor: initialCursor,
      nextCursor: cursor,
      messagesFetched,
      financeRelevantCount,
      ingestedCount,
      hasMore,
    },
  };
}

async function resolveStartCursor(explicit?: number): Promise<number> {
  if (explicit !== undefined) return explicit;
  const persisted = await financeShort.getMailboxCursor();
  return persisted.cursor;
}

async function financeDailyPipelineWorkflow(
  input: {
    readonly connectors?: NonNullable<
      Parameters<FinanceActivities["triggerConnectorSync"]>[0]
    >["connectors"];
    readonly forceFullSync?: boolean;
    readonly initialMailboxCursor?: number;
    readonly maxBatches?: number;
  } = {},
) {
  const startedAt = new Date().toISOString();
  const sync = await financeLong.triggerConnectorSync({
    ...(input.connectors === undefined ? {} : { connectors: input.connectors }),
    forceFullSync: input.forceFullSync ?? false,
  });
  const initialCursor = await resolveStartCursor(input.initialMailboxCursor);
  const { mailbox } = await drainMailboxPages(
    initialCursor,
    Math.max(1, input.maxBatches ?? 10),
  );
  const enrichment = await financeLong.runDailyEnrichment({
    sinceIso: startedAt,
    connectorSyncRunId: sync.runId,
    mailboxCursor: mailbox.nextCursor,
  });
  const health = await financeShort.verifyAdapterHealth({ syncResult: sync });
  return {
    startedAt,
    completedAt: new Date().toISOString(),
    sync,
    mailbox,
    enrichment,
    health,
  };
}

async function mailboxSafetySweepWorkflow(
  input: {
    readonly cursorEventSeq?: number;
    readonly maxBatches?: number;
    readonly batchLimit?: number;
  } = {},
) {
  const startedAt = new Date().toISOString();
  const initialCursor = await resolveStartCursor(input.cursorEventSeq);
  const { batchesProcessed, mailbox } = await drainMailboxPages(
    initialCursor,
    Math.max(1, input.maxBatches ?? 10),
    Math.max(1, input.batchLimit ?? 100),
  );
  let enrichmentTriggered = false;
  if (mailbox.ingestedCount > 0) {
    await financeLong.runDailyEnrichment({
      sinceIso: startedAt,
      mailboxCursor: mailbox.nextCursor,
    });
    enrichmentTriggered = true;
  }
  return {
    startedAt,
    completedAt: new Date().toISOString(),
    batchesProcessed,
    initialCursor,
    finalCursor: mailbox.nextCursor,
    totalMessagesFetched: mailbox.messagesFetched,
    totalFinanceRelevant: mailbox.financeRelevantCount,
    totalIngested: mailbox.ingestedCount,
    enrichmentTriggered,
  };
}

export const billingAndFinanceWorkflows = {
  runLlmBilledCostReconciliation,
  ...llmLedgerWorkflows,
  runExternalAccountMonitoring,
  runMonarchExportWorkflow,
  financeDailyPipelineWorkflow,
  mailboxSafetySweepWorkflow,
};
