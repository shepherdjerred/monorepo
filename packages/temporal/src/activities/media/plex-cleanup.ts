import type { MediaNetworkActivities } from "@shepherdjerred/media/automation";
import type { PlexExecution } from "@shepherdjerred/media/plex-events";
import { CancelledFailure } from "@temporalio/common";
import { watchExecution } from "./watch-execution.ts";
import { mediaCall } from "./call.ts";

type Activity = MediaNetworkActivities["observeMediaUpgradeCleanup"];
type Runtime = {
  plexBinding: {
    observeMediaUpgradeCleanup: (
      input: Parameters<Activity>[0],
      execution: PlexExecution,
    ) => ReturnType<Activity>;
  };
};

/** Preserve cancellation checks across lazy configuration and the purged ACK path. */
export function createPlexCleanupActivities(
  load: () => Promise<Runtime>,
): Pick<MediaNetworkActivities, "observeMediaUpgradeCleanup"> {
  return {
    observeMediaUpgradeCleanup: (input) =>
      mediaCall(async () => {
        const execution = watchExecution();
        const runtime = await load();
        if (execution.signal.aborted)
          throw new CancelledFailure("Media Activity cancelled");
        return await runtime.plexBinding.observeMediaUpgradeCleanup(
          input,
          execution,
        );
      }),
  };
}
