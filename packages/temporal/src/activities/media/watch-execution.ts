import { ApplicationFailure, Context } from "@temporalio/activity";
import { CancelledFailure } from "@temporalio/common";
import type { PlexExecution } from "@shepherdjerred/media/plex-events";
import { withSafeCause } from "./failure-cause.ts";

/** Invoked inside each observation, never captured by the cached runtime. */
export function watchExecution(context = Context.current()): PlexExecution {
  return {
    signal: context.cancellationSignal,
    checkpoint: () => {
      if (context.cancellationSignal.aborted)
        throw new CancelledFailure("Watch observation cancelled");
      context.heartbeat({ phase: "watch-observation" });
      return Promise.resolve();
    },
  };
}

/** External errors may contain scoped Plex URLs; serialize only this category. */
export async function watchCall<T>(work: () => Promise<T>): Promise<T> {
  try {
    const execution = watchExecution();
    if (execution.signal.aborted)
      throw new CancelledFailure("Watch observation cancelled");
    return await work();
  } catch (error) {
    if (error instanceof CancelledFailure)
      throw new CancelledFailure("Watch observation cancelled");
    throw withSafeCause(
      ApplicationFailure.create({
        message: "Watch observation failed",
        type: "WatchObservationFailure",
      }),
      error,
    );
  }
}

/** Run a media network activity with a fresh cancellation/heartbeat execution handle. */
export async function mediaNetworkCall<T>(
  work: (execution: PlexExecution) => Promise<T>,
): Promise<T> {
  try {
    const execution = watchExecution();
    if (execution.signal.aborted)
      throw new CancelledFailure("Media Activity cancelled");
    return await work(execution);
  } catch (error) {
    if (error instanceof CancelledFailure)
      throw new CancelledFailure("Media Activity cancelled");
    throw withSafeCause(
      ApplicationFailure.create({
        message: "Media Activity failed; inspect protected operation status",
        type: "MediaNetworkActivityFailure",
      }),
      error,
    );
  }
}
