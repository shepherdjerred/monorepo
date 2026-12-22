import type { MediaNetworkActivities } from "@shepherdjerred/media/automation";
import type {
  PlexEventActivities,
  PlexExecution,
} from "@shepherdjerred/media/plex-events";
import { CancelledFailure } from "@temporalio/common";
import { watchExecution, watchCall } from "./watch-execution.ts";
import { mediaCall } from "./call.ts";

type Activities = Pick<
  MediaNetworkActivities,
  "evaluateMediaRetention" | "sweepMediaWork"
> &
  PlexEventActivities;
type Runtime = {
  plexWatch: {
    [K in keyof Activities]: (
      input: Parameters<Activities[K]>[0],
      execution: PlexExecution,
    ) => ReturnType<Activities[K]>;
  };
};

/** Keep each public category while checking cancellation across lazy runtime loading. */
export function createPlexWatchActivities(
  load: () => Promise<Runtime>,
): Activities {
  return {
    evaluateMediaRetention: (input) =>
      mediaCall(async () => {
        const execution = watchExecution();
        const runtime = await load();
        if (execution.signal.aborted)
          throw new CancelledFailure("Media Activity cancelled");
        return runtime.plexWatch.evaluateMediaRetention(input, execution);
      }),
    sweepMediaWork: (input) =>
      mediaCall(async () => {
        const execution = watchExecution();
        const runtime = await load();
        if (execution.signal.aborted)
          throw new CancelledFailure("Media Activity cancelled");
        return runtime.plexWatch.sweepMediaWork(input, execution);
      }),
    observePlexEventHint: (input) =>
      watchCall(async () => {
        const execution = watchExecution();
        const runtime = await load();
        if (execution.signal.aborted)
          throw new CancelledFailure("Watch observation cancelled");
        return runtime.plexWatch.observePlexEventHint(input, execution);
      }),
  };
}
