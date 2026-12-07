import { ApplicationFailure, CancelledFailure } from "@temporalio/common";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { HeartbeatDetailsUpdater } from "#src/temporal/activity-runtime.ts";

/**
 * The heartbeat cadence and cancellation/deadline resilience of `heartbeatWhile`.
 *
 * Temporal fires an Activity's heartbeat timeout at `last beat + timeout`. A
 * beat interval EQUAL to that timeout therefore races it and loses about half
 * the time: the Activity is alive and beating, and the server reaps it anyway.
 * What reaches the Workflow is a bare Activity timeout — which the notification
 * send cannot tell apart from a Discord request that went unanswered, and
 * records as `unknown-delivery`, a dead end only an operator leaves.
 *
 * Separately, single-slot queues (`background`, `lake`, `crawl`) wedge
 * permanently if an Activity's inner I/O Promise hangs: an unguarded
 * `setInterval` keeps heartbeating forever, and even after Temporal cancels or
 * times out the Activity the worker cannot reclaim the slot until
 * `heartbeatWhile` settles.
 */

const heartbeats: unknown[] = [];
let heartbeatTimeoutMs: number | undefined = 10_000;
let startToCloseTimeoutMs: number | undefined = 30 * 60_000;
let abortController = new AbortController();
let cancelledDeferred = Promise.withResolvers<never>();

async function ignoreRejection(promise: Promise<unknown>): Promise<void> {
  try {
    await promise;
  } catch {
    // Expected in tests that simulate Temporal cancellation.
  }
}

async function captureRejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
    return null;
  } catch (error) {
    return error;
  }
}

function resetActivityContext(): void {
  heartbeats.length = 0;
  heartbeatTimeoutMs = 10_000;
  startToCloseTimeoutMs = 30 * 60_000;
  abortController = new AbortController();
  cancelledDeferred = Promise.withResolvers<never>();
  void ignoreRejection(cancelledDeferred.promise);
}

function cancelActivity(reason: string): CancelledFailure {
  const failure = new CancelledFailure(reason);
  abortController.abort(failure);
  cancelledDeferred.reject(failure);
  return failure;
}

vi.mock("@temporalio/activity", () => ({
  Context: {
    current: () => ({
      info: {
        activityType: "testBackgroundActivity",
        taskQueue: "scout-prod-background",
        heartbeatTimeoutMs,
        startToCloseTimeoutMs,
      },
      cancelled: cancelledDeferred.promise,
      cancellationSignal: abortController.signal,
      heartbeat: (details: unknown) => {
        heartbeats.push(details);
      },
    }),
  },
}));

const { heartbeatWhile } = await import("#src/temporal/activity-runtime.ts");

beforeEach(() => {
  resetActivityContext();
});

afterEach(() => {
  vi.useRealTimers();
  resetActivityContext();
});

function unstarted(): void {
  throw new Error("the action was never started");
}

function neverSettling(): Promise<never> {
  return new Promise<never>(() => {
    // Intentionally never settles to simulate a hung I/O call.
  });
}

/** Beats emitted while an action runs for `durationMs`, first beat included. */
async function beatsDuring(durationMs: number): Promise<number> {
  vi.useFakeTimers();
  let finish: () => void = unstarted;
  const action = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const running = heartbeatWhile({ phase: "test" }, async () => {
    await action;
  });
  await vi.advanceTimersByTimeAsync(durationMs);
  finish();
  await running;
  return heartbeats.length;
}

describe("heartbeatWhile cadence and lifecycle", () => {
  test("beats more than once inside a ten-second heartbeat timeout", async () => {
    // Twice within the timeout is the property: one beat is the opening one,
    // and the timeout must never be reached without another following it.
    expect(await beatsDuring(9000)).toBeGreaterThan(1);
  });

  test("scales the interval with the Activity's own timeout", async () => {
    heartbeatTimeoutMs = 30_000;

    // A long-timeout Activity does not need a beat every three seconds, and
    // the SDK would throttle them anyway.
    expect(await beatsDuring(9000)).toBe(1);
    expect(await beatsDuring(21_000)).toBeGreaterThan(1);
  });

  test("still beats for an Activity whose options set no heartbeat timeout", async () => {
    heartbeatTimeoutMs = undefined;

    expect(await beatsDuring(21_000)).toBeGreaterThan(1);
  });

  test("stops beating once the action settles and returns its result", async () => {
    vi.useFakeTimers();
    const result = await heartbeatWhile({ phase: "test" }, () =>
      Promise.resolve("done"),
    );
    expect(result).toBe("done");

    const afterSettling = heartbeats.length;
    await vi.advanceTimersByTimeAsync(60_000);

    expect(heartbeats).toHaveLength(afterSettling);
  });

  test("emits updated heartbeat details immediately and keeps them on later ticks", async () => {
    vi.useFakeTimers();
    let finish: () => void = unstarted;
    const action = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const running = heartbeatWhile(
      { intentKey: "k-1", phase: "preparing-notification-v2" },
      async (updateDetails) => {
        await vi.advanceTimersByTimeAsync(1500);
        updateDetails({ intentKey: "k-1", phase: "sending-to-discord-v2" });
        await action;
      },
    );

    await vi.advanceTimersByTimeAsync(5500);
    finish();
    await running;

    expect(heartbeats[0]).toEqual({
      intentKey: "k-1",
      phase: "preparing-notification-v2",
    });
    expect(heartbeats[1]).toEqual({
      intentKey: "k-1",
      phase: "sending-to-discord-v2",
    });
    expect(heartbeats.slice(1)).toEqual(
      Array.from({ length: heartbeats.length - 1 }, () => ({
        intentKey: "k-1",
        phase: "sending-to-discord-v2",
      })),
    );
    expect(heartbeats.length).toBeGreaterThanOrEqual(3);
  });
});

describe("heartbeatWhile cancellation and deadline resilience", () => {
  test("stops heartbeating and rejects with CancelledFailure when cancelled while action is hung", async () => {
    vi.useFakeTimers();
    const running = heartbeatWhile({ phase: "hung-io" }, () => neverSettling());
    const outcome = expect(running).rejects.toThrow(CancelledFailure);

    await vi.advanceTimersByTimeAsync(7000);
    expect(heartbeats.length).toBeGreaterThanOrEqual(3);

    const failure = cancelActivity("TIMED_OUT");
    await outcome;
    await expect(running).rejects.toBe(failure);

    const beatsAtCancel = heartbeats.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(heartbeats).toHaveLength(beatsAtCancel);
  });

  test("stops heartbeating and settles when only cancellationSignal aborts", async () => {
    vi.useFakeTimers();
    const running = heartbeatWhile({ phase: "hung-io" }, () => neverSettling());
    const outcome = expect(running).rejects.toThrow("worker-shutdown");

    await vi.advanceTimersByTimeAsync(4000);
    abortController.abort("worker-shutdown");

    await outcome;
    await expect(running).rejects.toBeInstanceOf(CancelledFailure);

    const beatsAtAbort = heartbeats.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(heartbeats).toHaveLength(beatsAtAbort);
  });

  test("stops heartbeating and settles when only context.cancelled rejects", async () => {
    vi.useFakeTimers();
    const running = heartbeatWhile({ phase: "hung-io" }, () => neverSettling());
    const failure = new CancelledFailure("WORKFLOW_CANCELLED");
    const outcome = expect(running).rejects.toBe(failure);

    await vi.advanceTimersByTimeAsync(4000);
    cancelledDeferred.reject(failure);

    await outcome;

    const beatsAtCancel = heartbeats.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(heartbeats).toHaveLength(beatsAtCancel);
  });

  test("rejects immediately without running action or heartbeating when already cancelled", async () => {
    const failure = cancelActivity("ALREADY_CANCELLED");
    const action = vi.fn(() => Promise.resolve("should-not-run"));

    await expect(
      heartbeatWhile({ phase: "pre-cancelled" }, action),
    ).rejects.toBe(failure);

    expect(action).not.toHaveBeenCalled();
    expect(heartbeats).toHaveLength(0);
  });

  test("makes updateDetails a no-op once cancelled or settled", async () => {
    vi.useFakeTimers();
    let capturedUpdater: HeartbeatDetailsUpdater | undefined;
    const running = heartbeatWhile({ phase: "hung-io" }, (updateDetails) => {
      capturedUpdater = updateDetails;
      return neverSettling();
    });
    const outcome = expect(running).rejects.toBeInstanceOf(CancelledFailure);

    cancelActivity("CANCELLED");
    await outcome;

    const beatsAtCancel = heartbeats.length;
    capturedUpdater?.({ phase: "stale-after-cancel" });
    expect(heartbeats).toHaveLength(beatsAtCancel);

    resetActivityContext();
    let settledUpdater: HeartbeatDetailsUpdater | undefined;
    await heartbeatWhile({ phase: "fast" }, (updateDetails) => {
      settledUpdater = updateDetails;
      return Promise.resolve("ok");
    });
    const beatsAtSettle = heartbeats.length;
    settledUpdater?.({ phase: "stale-after-settle" });
    expect(heartbeats).toHaveLength(beatsAtSettle);
  });

  test("enforces startToCloseTimeoutMs ceiling, stops heartbeating, and rejects cleanly when action hangs", async () => {
    vi.useFakeTimers();
    heartbeatTimeoutMs = 10_000;
    startToCloseTimeoutMs = 20_000;

    let capturedUpdater: HeartbeatDetailsUpdater | undefined;
    const running = heartbeatWhile({ phase: "hung-io" }, (updateDetails) => {
      capturedUpdater = updateDetails;
      return neverSettling();
    });
    const settled = captureRejection(running);

    await vi.advanceTimersByTimeAsync(19_000);
    expect(heartbeats.length).toBeGreaterThanOrEqual(5);

    await vi.advanceTimersByTimeAsync(1000);
    const error = await settled;

    expect(error).toBeInstanceOf(ApplicationFailure);
    if (error instanceof ApplicationFailure) {
      expect(error.type).toBe("ActivityStartToCloseDeadlineExceeded");
      expect(error.nonRetryable).toBe(false);
      expect(error.message).toContain("testBackgroundActivity");
      expect(error.message).toContain("20000ms");
    }

    const beatsAtDeadline = heartbeats.length;
    capturedUpdater?.({ phase: "stale-after-deadline" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(heartbeats).toHaveLength(beatsAtDeadline);
  });

  test("absorbs late rejection of an abandoned action without emitting unhandledRejection", async () => {
    vi.useFakeTimers();
    startToCloseTimeoutMs = 5000;

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);

    try {
      const deferred = Promise.withResolvers<string>();
      const running = heartbeatWhile(
        { phase: "hung-io" },
        () => deferred.promise,
      );
      const outcome =
        expect(running).rejects.toBeInstanceOf(ApplicationFailure);

      await vi.advanceTimersByTimeAsync(5000);
      await outcome;

      deferred.reject(new Error("late socket reset after deadline"));
      await vi.advanceTimersByTimeAsync(0);

      expect(unhandled).toHaveLength(0);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  test("propagates normal action rejections and clears timers", async () => {
    vi.useFakeTimers();
    const boom = new Error("domain failure");

    await expect(
      heartbeatWhile({ phase: "failing" }, () => Promise.reject(boom)),
    ).rejects.toBe(boom);

    const beatsAtFailure = heartbeats.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(heartbeats).toHaveLength(beatsAtFailure);
  });

  test.each([undefined, 0, Number.POSITIVE_INFINITY, 2_500_000_000])(
    "ignores non-finite, non-positive, or out-of-range startToCloseTimeoutMs (%s)",
    async (timeout) => {
      vi.useFakeTimers();
      startToCloseTimeoutMs = timeout;

      let finish: () => void = unstarted;
      const action = new Promise<string>((resolve) => {
        finish = () => {
          resolve("completed");
        };
      });

      const running = heartbeatWhile({ phase: "untimed" }, () => action);
      await vi.advanceTimersByTimeAsync(60_000);
      finish();

      await expect(running).resolves.toBe("completed");
    },
  );
});

describe("heartbeatWhile attempt abort signal", () => {
  test("aborts the attempt signal when startToCloseTimeoutMs expires", async () => {
    vi.useFakeTimers();
    startToCloseTimeoutMs = 5000;

    let capturedSignal: AbortSignal | undefined;
    let abortEvents = 0;
    const running = heartbeatWhile({ phase: "hung-io" }, (_update, signal) => {
      capturedSignal = signal;
      signal.addEventListener("abort", () => {
        abortEvents += 1;
      });
      return neverSettling();
    });
    const settled = captureRejection(running);

    expect(capturedSignal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(5000);
    const error = await settled;

    expect(error).toBeInstanceOf(ApplicationFailure);
    expect(capturedSignal?.aborted).toBe(true);
    expect(capturedSignal?.reason).toBe(error);
    expect(abortEvents).toBe(1);
  });

  test("aborts the attempt signal when Temporal cancels the activity", async () => {
    vi.useFakeTimers();

    let capturedSignal: AbortSignal | undefined;
    let abortEvents = 0;
    const running = heartbeatWhile({ phase: "hung-io" }, (_update, signal) => {
      capturedSignal = signal;
      signal.addEventListener("abort", () => {
        abortEvents += 1;
      });
      return neverSettling();
    });
    const outcome = expect(running).rejects.toBeInstanceOf(CancelledFailure);

    expect(capturedSignal?.aborted).toBe(false);
    const failure = cancelActivity("TIMED_OUT");
    await outcome;

    expect(capturedSignal?.aborted).toBe(true);
    expect(capturedSignal?.reason).toBe(failure);
    expect(abortEvents).toBe(1);
  });

  test("aborts the attempt signal when only context.cancelled rejects", async () => {
    vi.useFakeTimers();

    let capturedSignal: AbortSignal | undefined;
    const running = heartbeatWhile({ phase: "hung-io" }, (_update, signal) => {
      capturedSignal = signal;
      return neverSettling();
    });
    const failure = new CancelledFailure("WORKFLOW_CANCELLED");
    const outcome = expect(running).rejects.toBe(failure);

    expect(capturedSignal?.aborted).toBe(false);
    cancelledDeferred.reject(failure);
    await outcome;

    expect(capturedSignal?.aborted).toBe(true);
    expect(capturedSignal?.reason).toBe(failure);
  });
});
