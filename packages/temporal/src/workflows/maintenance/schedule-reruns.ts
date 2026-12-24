import {
  ApplicationFailure,
  isCancellation,
  log,
  proxyActivities,
} from "@temporalio/workflow";
import type { ScheduleRerunActivities } from "#activities/maintenance/schedule-reruns/activities.ts";
import type { ScheduleRerunPlan } from "#shared/schedule-reruns/types.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

// The ops queue, because the infra queue runs one Activity at a time and a long
// audit there would hold a tick past its execution timeout.
const { planScheduleReruns } = proxyActivities<ScheduleRerunActivities>({
  taskQueue: TASK_QUEUES.OPS,
  startToCloseTimeout: "1 minute",
  retry: { maximumAttempts: 3, initialInterval: "15 seconds" },
});

// One attempt. If the reply is lost the run may have started anyway, so the
// next tick reads the schedule again instead of triggering twice.
const { triggerScheduleRerun } = proxyActivities<ScheduleRerunActivities>({
  taskQueue: TASK_QUEUES.OPS,
  startToCloseTimeout: "1 minute",
  retry: { maximumAttempts: 1 },
});

/** Run opted-in schedules again after a transient failure, one at a time. */
export async function runScheduleReruns(): Promise<ScheduleRerunPlan> {
  const plan = await planScheduleReruns();
  const failed: string[] = [];
  for (const { scheduleId, decision } of plan.assessments) {
    if (decision.kind !== "rerun") continue;
    const { failedRunId, rerunNumber } = decision;
    try {
      const result = await triggerScheduleRerun({ scheduleId, failedRunId });
      log.info("Schedule rerun", { scheduleId, rerunNumber, ...result });
    } catch (error: unknown) {
      if (isCancellation(error)) throw error;
      log.error("Schedule rerun could not be triggered", {
        scheduleId,
        error,
      });
      failed.push(scheduleId);
    }
  }
  if (failed.length > 0)
    throw ApplicationFailure.create({
      message: `Could not trigger a rerun of ${failed.join(", ")}`,
      type: "ScheduleRerunTriggerFailed",
    });
  return plan;
}
