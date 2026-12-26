import { ContentOperatorError } from "#lib/delivery/content-recovery/request.ts";
import { DELIVERY_SCHEDULES } from "#schedules/delivery.ts";

type ScheduleReader = {
  describe: () => Promise<{
    state: { paused: boolean };
    info: { runningActions: readonly unknown[] };
    action: { workflowType: string; taskQueue: string };
  }>;
};

/**
 * Recovery stops the Delivery Activity host, so a run that either Schedule
 * starts afterwards cannot finish and blocks the recovery partway (INC-258).
 */
export async function requirePausedDeliverySchedules(schedules: {
  getHandle: (id: string) => ScheduleReader;
}): Promise<void> {
  for (const { id, workflowType, taskQueue } of DELIVERY_SCHEDULES) {
    const schedule = await schedules.getHandle(id).describe();
    if (
      !schedule.state.paused ||
      schedule.info.runningActions.length > 0 ||
      schedule.action.workflowType !== workflowType ||
      schedule.action.taskQueue !== taskQueue
    )
      throw new ContentOperatorError(
        `Pause the ${id} Schedule and wait for its running actions to finish before operator recovery`,
      );
  }
}
