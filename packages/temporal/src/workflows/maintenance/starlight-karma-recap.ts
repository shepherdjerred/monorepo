import { log, proxyActivities } from "@temporalio/workflow";
import type { StarlightKarmaRecapActivities } from "#activities/maintenance/starlight-karma-recap.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const { triggerStarlightKarmaRecap } =
  proxyActivities<StarlightKarmaRecapActivities>({
    taskQueue: TASK_QUEUES.INFRA,
    startToCloseTimeout: "45 seconds",
    retry: {
      // One attempt per tick: the schedule fires every minute and the bot
      // serializes recap runs with SingleFlight.
      maximumAttempts: 1,
    },
  });

export async function runStarlightKarmaRecap() {
  const result = await triggerStarlightKarmaRecap();
  log.info("Starlight Karma Bot recap tick", result);
  return result;
}
