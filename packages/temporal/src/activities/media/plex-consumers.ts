import type { MediaNetworkActivities } from "@shepherdjerred/media/automation";
import type { PlexExecution } from "@shepherdjerred/media/plex-events";
import { CancelledFailure } from "@temporalio/common";
import { watchExecution } from "./watch-execution.ts";
import { mediaCall } from "./call.ts";

type Activities = Pick<
  MediaNetworkActivities,
  "finalizeMediaAcquisition" | "deliverMediaNotification"
>;
type Runtime = {
  plexBinding: {
    [K in keyof Activities]: (
      input: Parameters<Activities[K]>[0],
      execution: PlexExecution,
    ) => ReturnType<Activities[K]>;
  };
};

/** Generic Media categories retain their existing public contracts. */
export function createPlexBoundConsumerActivities(
  load: () => Promise<Runtime>,
): Activities {
  async function call<T>(
    work: (runtime: Runtime, execution: PlexExecution) => Promise<T>,
  ) {
    return mediaCall(async () => {
      const execution = watchExecution();
      const runtime = await load();
      if (execution.signal.aborted)
        throw new CancelledFailure("Media Activity cancelled");
      return await work(runtime, execution);
    });
  }
  return {
    finalizeMediaAcquisition: (input) =>
      call((runtime, execution) =>
        runtime.plexBinding.finalizeMediaAcquisition(input, execution),
      ),
    deliverMediaNotification: (input) =>
      call((runtime, execution) =>
        runtime.plexBinding.deliverMediaNotification(input, execution),
      ),
  };
}
