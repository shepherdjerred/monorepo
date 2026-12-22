import { log, proxyActivities } from "@temporalio/workflow";
import type { CiBudgetAuditActivities } from "#activities/ops/ci-budget-audit/activities.ts";
import type { CiBudgetAuditResult } from "#activities/ops/ci-budget-audit/types.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const { runCiBudgetAudit } = proxyActivities<CiBudgetAuditActivities>({
  taskQueue: TASK_QUEUES.OPS,
  startToCloseTimeout: "6 minutes",
  heartbeatTimeout: "2 minutes",
  retry: {
    maximumAttempts: 2,
  },
});

export async function runCiBudgetAuditWorkflow(): Promise<CiBudgetAuditResult> {
  const result = await runCiBudgetAudit();
  if (result.breachCount === 0) {
    log.info("Weekly CI budget audit passed", {
      isoWeek: result.isoWeek,
      verifyRunsAnalyzed: result.summary.verifyRunsAnalyzed,
      mergedPrCount: result.summary.mergedPrCount,
    });
  } else {
    log.warn("Weekly CI budget audit detected budget breaches", {
      isoWeek: result.isoWeek,
      breachCount: result.breachCount,
      trackerWritesPaused: result.trackerWritesPaused,
      actions: result.actions,
    });
  }
  return result;
}
