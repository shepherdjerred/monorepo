import { log, proxyActivities, sleep } from "@temporalio/workflow";
import type {
  StormMapPicturesActivities,
  StormMapPicturesResult,
} from "#activities/homelab/storm-maps/map-pictures.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

/** A Minecraft restart takes minutes, so later attempts wait well past one. */
const ATTEMPTS = 3;
const WAIT_FOR_SERVER = "20 minutes";

const { drawStormMapPictures } = proxyActivities<StormMapPicturesActivities>({
  taskQueue: TASK_QUEUES.INFRA,
  startToCloseTimeout: "30 minutes",
  heartbeatTimeout: "2 minutes",
  // Every picture is stored as it is finished, so a repeat skips those.
  retry: { maximumAttempts: 3, initialInterval: "1 minute" },
});

/**
 * Refreshes the overhead pictures Storm Stats serves. When the Minecraft
 * server is away, it tries twice more and then leaves the rest for tomorrow.
 */
export async function runStormMapPictures(): Promise<StormMapPicturesResult> {
  for (let attempt = 1; ; attempt++) {
    const result = await drawStormMapPictures();
    log.info("Storm map pictures", { ...result, attempt });
    if (attempt === ATTEMPTS || result.status !== "stopped") return result;
    await sleep(WAIT_FOR_SERVER);
  }
}
