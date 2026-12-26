import {
  ActivityFailure,
  continueAsNew,
  isCancellation,
  log,
  sleep,
} from "@temporalio/workflow";
import type { MediaWorkflowResult } from "@shepherdjerred/media/automation";
import { finish, network, writes } from "./acquisition/activities.ts";

/**
 * One look at a download. Nothing else starts this job again, so an outage that
 * outlasts an Activity's retries must cost one look, not the download's cleanup.
 */
async function torrentRemoved(input: {
  operationId: string;
  torrentId: string;
}): Promise<boolean> {
  try {
    const seen = await network.evaluateMediaSeeding(input);
    if (seen.status !== "removable") return seen.status === "removed";
    const removal = await writes.removeMediaTorrent(input);
    return removal.status === "removed";
  } catch (error) {
    if (isCancellation(error) || !(error instanceof ActivityFailure))
      throw error;
    log.warn("Could not check a download; trying again in 10 minutes", {
      torrentId: input.torrentId,
      error,
    });
    return false;
  }
}

export async function maintainMediaTorrentWorkflow(input: {
  operationId: string;
  torrentId: string;
}): Promise<MediaWorkflowResult> {
  for (let poll = 0; poll < 100; poll++) {
    if (await torrentRemoved(input))
      return finish(input.operationId, { status: "completed" });
    await sleep("10 minutes");
  }
  return continueAsNew<typeof maintainMediaTorrentWorkflow>(input);
}
