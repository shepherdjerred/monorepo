import type { MediaNetworkActivities } from "@shepherdjerred/media/automation";
import type { createMediaNetworkRuntime } from "@shepherdjerred/media/automation/network";
import { CancelledFailure } from "@temporalio/common";
import { mediaNetworkCall } from "./watch-execution.ts";

export function createCatalogCoverageWorkerActivities(
  load: () => Promise<
    Pick<
      Awaited<ReturnType<typeof createMediaNetworkRuntime>>,
      "catalogCoverage"
    >
  >,
): Pick<MediaNetworkActivities, "expandCatalogRequests"> {
  return {
    expandCatalogRequests: (input) =>
      mediaNetworkCall(async (execution) => {
        const runtime = await load();
        if (execution.signal.aborted)
          throw new CancelledFailure("Media Activity cancelled");
        return runtime.catalogCoverage.expandCatalogRequests(input, execution);
      }),
  };
}
