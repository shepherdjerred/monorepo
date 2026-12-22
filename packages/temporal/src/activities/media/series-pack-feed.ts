import type { MediaNetworkActivities } from "@shepherdjerred/media/automation";
import type { createMediaNetworkRuntime } from "@shepherdjerred/media/automation/network";
import { CancelledFailure } from "@temporalio/common";
import { mediaNetworkCall } from "./watch-execution.ts";

/** Check cancellation before dispatching to a lazily loaded pack-feed runtime. */
export function createSeriesPackFeedWorkerActivities(
  load: () => Promise<
    Pick<
      Awaited<ReturnType<typeof createMediaNetworkRuntime>>,
      "seriesPackFeed"
    >
  >,
): Pick<MediaNetworkActivities, "matchSeriesPackFeedSource"> {
  return {
    matchSeriesPackFeedSource: (input) => {
      return mediaNetworkCall(async (execution) => {
        const runtime = await load();
        if (execution.signal.aborted)
          throw new CancelledFailure("Media Activity cancelled");
        return runtime.seriesPackFeed.matchSeriesPackFeedSource(
          input,
          execution,
        );
      });
    },
  };
}
