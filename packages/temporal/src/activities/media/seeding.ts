import type { MediaNetworkActivities } from "@shepherdjerred/media/automation";
import type { createMediaNetworkRuntime } from "@shepherdjerred/media/automation/network";
import { CancelledFailure } from "@temporalio/common";
import { mediaNetworkCall } from "./watch-execution.ts";

/** Check cancellation before dispatching to a lazily loaded seeding runtime. */
export function createSeedingWorkerActivities(
  load: () => Promise<
    Pick<Awaited<ReturnType<typeof createMediaNetworkRuntime>>, "seeding">
  >,
): Pick<MediaNetworkActivities, "evaluateMediaSeeding" | "removeMediaTorrent"> {
  return {
    evaluateMediaSeeding: (input) => {
      return mediaNetworkCall(async (execution) => {
        const runtime = await load();
        if (execution.signal.aborted)
          throw new CancelledFailure("Media Activity cancelled");
        return runtime.seeding.evaluateMediaSeeding(input, execution);
      });
    },
    removeMediaTorrent: (input) => {
      return mediaNetworkCall(async (execution) => {
        const runtime = await load();
        if (execution.signal.aborted)
          throw new CancelledFailure("Media Activity cancelled");
        return runtime.seeding.removeMediaTorrent(input, execution);
      });
    },
  };
}
