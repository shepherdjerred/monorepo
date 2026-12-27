import { runExternalAccountMonitoring } from "./external-account-monitoring.ts";
import { financeDailyPipelineWorkflow } from "#workflows/finance/daily-pipeline.ts";
import { mailboxSafetySweepWorkflow } from "#workflows/finance/mailbox-safety-sweep.ts";
import {
  llmLedgerWorkflows,
  runLlmBilledCostReconciliation,
} from "#workflows/llm-billed-cost.ts";
import { runMonarchExportWorkflow } from "#workflows/monarch/monarch-export-workflow.ts";

export const billingAndFinanceWorkflows = {
  runLlmBilledCostReconciliation,
  ...llmLedgerWorkflows,
  runExternalAccountMonitoring,
  runMonarchExportWorkflow,
  financeDailyPipelineWorkflow,
  mailboxSafetySweepWorkflow,
};
