import type { MediaNetworkActivities } from "@shepherdjerred/media/automation";
import type { createMediaNetworkRuntime } from "@shepherdjerred/media/automation/network";
import { CancelledFailure } from "@temporalio/common";
import { mediaNetworkCall } from "./watch-execution.ts";

/** Check cancellation before dispatching to a lazily loaded provider-feed runtime. */
export function createProviderFeedWorkerActivitiesV1(
  load: () => Promise<
    Pick<Awaited<ReturnType<typeof createMediaNetworkRuntime>>, "providerFeed">
  >,
): Pick<MediaNetworkActivities, "matchProviderFeedSource"> {
  return {
    matchProviderFeedSource: (input) => {
      return mediaNetworkCall(async (execution) => {
        const runtime = await load();
        if (execution.signal.aborted)
          throw new CancelledFailure("Media Activity cancelled");
        return runtime.providerFeed.matchProviderFeedSource(input, execution);
      });
    },
  };
}
