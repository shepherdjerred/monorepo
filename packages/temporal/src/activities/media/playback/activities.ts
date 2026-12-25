import { CancelledFailure } from "@temporalio/common";
import type { PlaybackActivities } from "@shepherdjerred/media/playback";
import { createActivityObservability } from "#activities/activity-observability.ts";
import {
  watchCall,
  watchExecution,
} from "#activities/media/watch-execution.ts";

const { jsonLog } = createActivityObservability("media-activity", "media");

type Runtime = {
  playback: {
    reconcile: (
      signal?: AbortSignal,
    ) => ReturnType<PlaybackActivities["reconcileMediaPlayback"]>;
  };
  requestInterests: {
    reconcile: () => Promise<{ nextCursor: string | null; processed: number }>;
  };
};
export function createPlaybackWorkerActivities(
  load: () => Promise<Runtime>,
): PlaybackActivities {
  return {
    reconcileMediaPlayback: () =>
      watchCall(async () => {
        const execution = watchExecution();
        const runtime = await load();
        await execution.checkpoint();
        const result = await runtime.playback.reconcile(execution.signal);
        if (execution.signal.aborted)
          throw new CancelledFailure("Watch observation cancelled");
        if (result.rejections.length > 0)
          jsonLog("warning", "Plex playback sessions rejected", {
            rejected: result.rejections.length,
            reasons: [...new Set(result.rejections)].sort(),
          });
        return result;
      }),
    reconcileMediaRequestInterests: () =>
      watchCall(async () => {
        const execution = watchExecution();
        const runtime = await load();
        await execution.checkpoint();
        const result = await runtime.requestInterests.reconcile();
        if (execution.signal.aborted)
          throw new CancelledFailure("Watch observation cancelled");
        return result;
      }),
  };
}
