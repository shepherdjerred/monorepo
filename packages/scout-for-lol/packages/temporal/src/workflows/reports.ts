import {
  continueAsNew,
  deprecatePatch,
  setHandler,
  workflowInfo,
} from "@temporalio/workflow";
import {
  ScoutReportLakeInputSchema,
  ScoutReportRunInputSchema,
  ScoutReportScheduleReconcilerInputSchema,
  type ScoutReportLakeInput,
  type ScoutReportRunInput,
  type ScoutReportScheduleReconcilerInput,
  type ScoutWorkflowStatus,
} from "#src/contracts.ts";
import { reconcileReportSchedulesSignal } from "#src/signals.ts";
import {
  backgroundActivities,
  lakeActivities,
  scheduledReportActivities,
} from "./activity-options.ts";
import { setWorkflowPhase } from "#src/workflow-ui-interceptor.ts";

export async function scoutReportLakeWorkflow(
  rawInput: ScoutReportLakeInput,
): Promise<ScoutWorkflowStatus> {
  const raw: unknown = rawInput;
  const input = ScoutReportLakeInputSchema.parse(raw);
  setWorkflowPhase("**Phase:** running report-lake maintenance");
  await lakeActivities(input.stage).runReportLakeJob(input);
  return "completed";
}

export async function scoutReportRunWorkflow(
  rawInput: ScoutReportRunInput,
): Promise<ScoutWorkflowStatus> {
  const input = ScoutReportRunInputSchema.parse(rawInput);
  setWorkflowPhase("**Phase:** generating a Scout report");
  // A schedule occurrence stays queued for a day. A manual run keeps the
  // shared two-hour background budget so its caller is not left waiting.
  if (input.source === "schedule") {
    deprecatePatch("scout-scheduled-report-isolated-queue-v1");
  }
  const reportActivities =
    input.source === "schedule"
      ? scheduledReportActivities(input.stage)
      : backgroundActivities(input.stage);
  await reportActivities.runReport({
    ...input,
    workflowRunId: workflowInfo().runId,
  });
  return "completed";
}

export async function scoutReportScheduleReconcilerWorkflow(
  rawInput: ScoutReportScheduleReconcilerInput,
): Promise<{ status: ScoutWorkflowStatus; processed: number }> {
  const raw: unknown = rawInput;
  const input = ScoutReportScheduleReconcilerInputSchema.parse(raw);
  let signalled = true;
  let processed = 0;
  setHandler(reconcileReportSchedulesSignal, () => {
    signalled = true;
  });

  while (signalled) {
    setWorkflowPhase("**Phase:** reconciling database-backed report schedules");
    signalled = false;
    const result = await backgroundActivities(
      input.stage,
    ).drainReportScheduleOutbox(input);
    processed += result.processed;
    if (result.remaining > 0) {
      signalled = true;
    }
    if (workflowInfo().continueAsNewSuggested) {
      await continueAsNew<typeof scoutReportScheduleReconcilerWorkflow>(input);
    }
  }
  setWorkflowPhase("**Phase:** report schedules are reconciled");
  return { status: "completed", processed };
}
