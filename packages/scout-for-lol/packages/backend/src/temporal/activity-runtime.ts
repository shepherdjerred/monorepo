import configuration from "#src/configuration.ts";
import { createLogger } from "#src/logger.ts";
import { ScoutBackgroundJobInputSchema } from "@scout-for-lol/temporal";
import type {
  ScoutQueueCanaryProbeInput,
  ScoutQueueCanaryProbeResult,
} from "@scout-for-lol/temporal/contracts";
import { Context } from "@temporalio/activity";
import { ApplicationFailure, CancelledFailure } from "@temporalio/common";
import type { z } from "zod";

const logger = createLogger("scout-temporal-activity-runtime");

export function unavailable(activity: string): never {
  throw ApplicationFailure.nonRetryable(
    `Scout Temporal activity ${activity} has no enabled workload owner`,
    "DisabledWorkload",
  );
}

export function probeQueue(
  input: ScoutQueueCanaryProbeInput,
): Promise<ScoutQueueCanaryProbeResult> {
  const taskQueue = Context.current().info.taskQueue;
  Context.current().heartbeat({
    canaryId: input.canaryId,
    queueClass: input.queueClass,
    taskQueue,
  });
  return Promise.resolve({ ...input, taskQueue });
}

export function scheduleReconciliationEnabled(): boolean {
  return configuration.temporalScheduleReconciliation !== "disabled";
}

export const NonSupportBackgroundJobInputSchema =
  ScoutBackgroundJobInputSchema.extend({
    kind: ScoutBackgroundJobInputSchema.shape.kind.exclude([
      "support-inbox",
      "bucks-reconciliation",
      "weekly-bucks-leaderboard",
      "mvp-tally-refresh",
    ]),
  });
export type NonSupportBackgroundJobInput = z.infer<
  typeof NonSupportBackgroundJobInputSchema
>;

/**
 * How often to beat, as a fraction of the Activity's own heartbeat timeout.
 *
 * A fixed interval equal to the timeout is a race the Activity loses about
 * half the time: the server's timer fires at `last heartbeat + timeout`, and
 * the next beat is issued at exactly that instant. A live Activity killed that
 * way reaches its Workflow as a bare timeout — which, for the notification
 * send, is indistinguishable from a Discord request that went unanswered and
 * is recorded as `unknown-delivery`. A third of the timeout leaves room for
 * two missed beats before the server gives up; the SDK throttles what actually
 * reaches the server to 80% of the timeout, so beating more often is free.
 */
const HEARTBEAT_INTERVAL_DIVISOR = 3;
const MINIMUM_HEARTBEAT_INTERVAL_MS = 1000;
/** For an Activity whose options set no heartbeat timeout: nothing can lapse. */
const UNTIMED_HEARTBEAT_INTERVAL_MS = 10_000;

function heartbeatIntervalMs(heartbeatTimeoutMs: number | undefined): number {
  return heartbeatTimeoutMs === undefined
    ? UNTIMED_HEARTBEAT_INTERVAL_MS
    : Math.max(
        MINIMUM_HEARTBEAT_INTERVAL_MS,
        Math.floor(heartbeatTimeoutMs / HEARTBEAT_INTERVAL_DIVISOR),
      );
}

/**
 * Maximum delay safe for JS timers (`2^31 - 1` ms, ~24.8 days). Delays larger
 * than this overflow signed 32-bit timer internals and fire immediately.
 */
const MAX_SAFE_TIMER_MS = 2_147_483_647;

function finiteStartToCloseTimeoutMs(
  startToCloseTimeoutMs: number | undefined,
): number | undefined {
  if (
    startToCloseTimeoutMs === undefined ||
    !Number.isFinite(startToCloseTimeoutMs) ||
    startToCloseTimeoutMs <= 0 ||
    startToCloseTimeoutMs > MAX_SAFE_TIMER_MS
  ) {
    return undefined;
  }
  return startToCloseTimeoutMs;
}

function cancellationErrorFromSignal(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) {
    return signal.reason;
  }
  return new CancelledFailure(
    signal.reason === undefined ? "Activity cancelled" : String(signal.reason),
  );
}

function isCancellationError(error: unknown): boolean {
  if (error instanceof CancelledFailure) {
    return true;
  }
  return error instanceof Error && error.name === "AbortError";
}

function activityMeta(context: Context): {
  activityType: string;
  taskQueue: string;
} {
  const activityType =
    typeof context.info.activityType === "string" &&
    context.info.activityType.length > 0
      ? context.info.activityType
      : "unknown";
  const taskQueue =
    typeof context.info.taskQueue === "string" &&
    context.info.taskQueue.length > 0
      ? context.info.taskQueue
      : "unknown";
  return { activityType, taskQueue };
}

async function ignoreRejection(promise: Promise<unknown>): Promise<void> {
  try {
    await promise;
  } catch {
    // Rejection is observed by a sibling racer or intentionally discarded.
  }
}

async function deferTwoMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

async function deferredAbortError(signal: AbortSignal): Promise<never> {
  await deferTwoMicrotasks();
  throw cancellationErrorFromSignal(signal);
}

async function awaitCancelled(
  cancelled: Promise<never>,
  onCancel: (reason?: unknown) => void,
): Promise<never> {
  try {
    return await cancelled;
  } catch (error) {
    onCancel(error);
    throw error;
  }
}

async function observeAbandonedRejection(
  actionPromise: Promise<unknown>,
  onAbandonedError: (error: unknown) => void,
): Promise<void> {
  try {
    await actionPromise;
  } catch (error) {
    onAbandonedError(error);
  }
}

function createCancellationRacers(
  context: Context,
  onCancel: (reason?: unknown) => void,
): { racers: Promise<never>[]; cleanup: () => void } {
  const { cancellationSignal } = context;
  const abortDeferred = Promise.withResolvers<never>();
  void ignoreRejection(abortDeferred.promise);

  const rejectAfterCancellationMicrotasks = async (): Promise<void> => {
    await deferTwoMicrotasks();
    abortDeferred.reject(cancellationErrorFromSignal(cancellationSignal));
  };

  const onAbort = (): void => {
    onCancel(cancellationErrorFromSignal(cancellationSignal));
    // Defer the signal-derived rejection by two microtasks so `context.cancelled`
    // (carrying Temporal's exact `CancelledFailure`) wins `Promise.race` when
    // both fire in the same turn, while still settling promptly if only
    // `cancellationSignal` aborted.
    void rejectAfterCancellationMicrotasks();
  };
  cancellationSignal.addEventListener("abort", onAbort, { once: true });

  const cancelledRace = awaitCancelled(context.cancelled, onCancel);
  void ignoreRejection(cancelledRace);

  return {
    racers: [cancelledRace, abortDeferred.promise],
    cleanup: () => {
      cancellationSignal.removeEventListener("abort", onAbort);
    },
  };
}

function createDeadlineRacer(
  context: Context,
  onExpire: (reason?: unknown) => void,
): { promise: Promise<never>; clear: () => void } | undefined {
  const startToCloseTimeoutMs = finiteStartToCloseTimeoutMs(
    context.info.startToCloseTimeoutMs,
  );
  if (startToCloseTimeoutMs === undefined) {
    return undefined;
  }
  const deferred = Promise.withResolvers<never>();
  void ignoreRejection(deferred.promise);
  const timer = setTimeout(() => {
    const { activityType, taskQueue } = activityMeta(context);
    const failure = ApplicationFailure.retryable(
      `Temporal activity ${activityType} exceeded startToCloseTimeoutMs (${String(startToCloseTimeoutMs)}ms)`,
      "ActivityStartToCloseDeadlineExceeded",
      {
        activityType,
        taskQueue,
        startToCloseTimeoutMs,
      },
    );
    onExpire(failure);
    logger.warn(
      "Temporal activity exceeded startToCloseTimeoutMs; stopping heartbeats and releasing worker slot",
      {
        activityType,
        taskQueue,
        startToCloseTimeoutMs,
      },
    );
    deferred.reject(failure);
  }, startToCloseTimeoutMs);
  return {
    promise: deferred.promise,
    clear: () => {
      clearTimeout(timer);
    },
  };
}

export type HeartbeatDetailsUpdater = (
  nextDetails: Record<string, unknown>,
) => void;

/**
 * Heartbeat a Temporal Activity while `action` runs, bounding both heartbeats
 * and the Activity's worker slot against hung I/O Promises.
 *
 * Single-slot queues (`background`, `lake`, `crawl`) wedge indefinitely if an
 * Activity's inner Promise never settles: an unguarded `setInterval` keeps
 * heartbeating forever, and even after Temporal cancels or times out the
 * Activity the worker cannot reclaim the slot until this Promise settles.
 * Racing `action` against `context.cancelled`, `context.cancellationSignal`,
 * and an in-process `startToCloseTimeoutMs` ceiling guarantees heartbeats stop
 * and the slot is freed.
 */
export async function heartbeatWhile<T>(
  details: Record<string, unknown>,
  action: (
    updateDetails: HeartbeatDetailsUpdater,
    signal: AbortSignal,
  ) => Promise<T>,
): Promise<T> {
  const context = Context.current();
  const { cancellationSignal } = context;

  if (cancellationSignal.aborted) {
    const abortFallback = deferredAbortError(cancellationSignal);
    void ignoreRejection(abortFallback);
    return await Promise.race([context.cancelled, abortFallback]);
  }

  let currentDetails = details;
  let settled = false;
  let racedOut = false;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  let deadline: { promise: Promise<never>; clear: () => void } | undefined;
  const attemptAbort = new AbortController();

  const stopTimers = (): void => {
    settled = true;
    if (heartbeatTimer !== undefined) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = undefined;
    }
    if (deadline !== undefined) {
      deadline.clear();
      deadline = undefined;
    }
  };

  const markAbandonedAndStop = (reason?: unknown): void => {
    if (settled) {
      return;
    }
    racedOut = true;
    stopTimers();
    if (!attemptAbort.signal.aborted) {
      attemptAbort.abort(reason);
    }
  };

  const updateDetails: HeartbeatDetailsUpdater = (nextDetails) => {
    if (settled || cancellationSignal.aborted) {
      return;
    }
    currentDetails = nextDetails;
    context.heartbeat(currentDetails);
  };

  const cancellation = createCancellationRacers(context, markAbandonedAndStop);
  deadline = createDeadlineRacer(context, markAbandonedAndStop);
  const racers: Promise<T>[] =
    deadline === undefined
      ? cancellation.racers
      : [...cancellation.racers, deadline.promise];

  context.heartbeat(currentDetails);
  heartbeatTimer = setInterval(() => {
    if (settled || cancellationSignal.aborted) {
      stopTimers();
      return;
    }
    context.heartbeat(currentDetails);
  }, heartbeatIntervalMs(context.info.heartbeatTimeoutMs));

  try {
    const actionPromise = action(updateDetails, attemptAbort.signal);
    void observeAbandonedRejection(actionPromise, (error) => {
      if (!racedOut) {
        return;
      }
      if (cancellationSignal.aborted && isCancellationError(error)) {
        return;
      }
      const { activityType, taskQueue } = activityMeta(context);
      logger.warn(
        "Abandoned Temporal activity action rejected after settlement",
        {
          activityType,
          taskQueue,
          error: error instanceof Error ? error.message : String(error),
        },
      );
    });
    return await Promise.race([actionPromise, ...racers]);
  } finally {
    stopTimers();
    cancellation.cleanup();
    if (!attemptAbort.signal.aborted) {
      attemptAbort.abort();
    }
  }
}
