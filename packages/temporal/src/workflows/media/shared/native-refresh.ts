import {
  ActivityCancellationType,
  CancellationScope,
  condition,
  type ActivityOptions,
} from "@temporalio/workflow";
import type { MediaNetworkActivities } from "@shepherdjerred/media/automation";

export const NATIVE_NETWORK_ACTIVITY_OPTIONS: ActivityOptions = {
  startToCloseTimeout: "2 minutes",
  scheduleToCloseTimeout: "5 minutes",
  retry: { maximumAttempts: 2, initialInterval: "5 seconds" },
};

export const NATIVE_FILE_ACTIVITY_OPTIONS: ActivityOptions = {
  startToCloseTimeout: "12 hours",
  scheduleToCloseTimeout: "25 hours",
  heartbeatTimeout: "1 minute",
  cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
  retry: { maximumAttempts: 2, initialInterval: "5 seconds" },
};

/** Observation refresh shares the physical scope; failure drains the original executor before settlement. */
export async function withRefresh<T>(
  work: () => Promise<T>,
  observe: () => Promise<void>,
): Promise<T> {
  const scope = new CancellationScope();
  let physical: Promise<T> | undefined;
  try {
    return await scope.run(async () => {
      await observe();
      const state = { done: false };
      const isDone = () => state.done;
      physical = (async () => {
        try {
          return await work();
        } finally {
          state.done = true;
        }
      })();
      const [result] = await Promise.all([
        physical,
        refreshWhileActive(observe, isDone),
      ]);
      return result;
    });
  } catch (error) {
    scope.cancel();
    await CancellationScope.nonCancellable(async () => {
      if (physical !== undefined) await Promise.allSettled([physical]);
    });
    throw error;
  }
}

async function refreshWhileActive(
  observe: () => Promise<void>,
  isDone: () => boolean,
): Promise<void> {
  while (!isDone()) {
    if (await condition(isDone, "30 seconds")) return;
    try {
      await observe();
    } catch (error) {
      if (!isDone()) throw error;
    }
  }
}

export async function finishNativeMediaOperation(
  finishMediaOperation: MediaNetworkActivities["finishMediaOperation"],
  operationId: string,
  success: boolean,
  reason: string | null,
): Promise<void> {
  await finishMediaOperation({
    operationId,
    status: success ? "completed" : "reconciling",
    reason,
  });
}

export async function runNativeRecoveryReview(options: {
  operationId: string;
  applying: boolean;
  skipPriorCheck?: boolean;
  failureReason: (error: unknown) => string;
  getState: () => Promise<{ state: string; applied: boolean }>;
  runFiles: () => Promise<void>;
  observe: () => Promise<void>;
  finishMediaOperation: MediaNetworkActivities["finishMediaOperation"];
}): Promise<void> {
  try {
    let shouldRun = true;
    if (options.skipPriorCheck !== true) {
      const state = await options.getState();
      shouldRun =
        !state.applied &&
        (options.applying || state.state !== "awaiting_review");
    }
    if (shouldRun) {
      await withRefresh(options.runFiles, options.observe);
    }
    await finishNativeMediaOperation(
      options.finishMediaOperation,
      options.operationId,
      true,
      null,
    );
  } catch (error) {
    const settled = await CancellationScope.nonCancellable(async () => {
      const state = await options.getState();
      const success =
        state.applied ||
        (!options.applying && state.state === "awaiting_review");
      await finishNativeMediaOperation(
        options.finishMediaOperation,
        options.operationId,
        success,
        success ? null : options.failureReason(error),
      );
      return success;
    });
    if (!settled) throw error;
  }
}
