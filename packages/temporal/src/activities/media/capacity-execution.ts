import { ApplicationFailure, Context } from "@temporalio/activity";
import { CancelledFailure } from "@temporalio/common";
import { withSafeCause } from "./failure-cause.ts";

/** Per-invocation Activity cancellation and heartbeat handle. */
export function capacityExecution(context = Context.current()) {
  return {
    signal: context.cancellationSignal,
    checkpoint: () => {
      if (context.cancellationSignal.aborted)
        throw new CancelledFailure("Capacity observation cancelled");
      context.heartbeat({ phase: "capacity-observation" });
      return Promise.resolve();
    },
  };
}

export async function capacityCall<T>(
  work: (execution: ReturnType<typeof capacityExecution>) => Promise<T>,
): Promise<T> {
  const execution = capacityExecution();
  try {
    if (execution.signal.aborted)
      throw new CancelledFailure("Capacity observation cancelled");
    return await work(execution);
  } catch (error) {
    if (error instanceof CancelledFailure) throw error;
    throw withSafeCause(
      ApplicationFailure.create({
        message: "Capacity observation failed",
        type: "CapacityObservationFailure",
      }),
      error,
    );
  }
}
