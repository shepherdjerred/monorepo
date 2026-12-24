import {
  ActivityCancellationDetails,
  ApplicationFailure,
  CancelledFailure,
} from "@temporalio/common";
import { MockActivityEnvironment } from "@temporalio/testing";
import { expect, test, vi } from "vitest";
import {
  requireTimeForRetry,
  retryOnlyWhenInterrupted,
} from "./interruption.ts";

const MINUTE_MS = 60_000;

test("a genuine failure is not retryable and keeps its type", async () => {
  class VerificationError extends Error {
    override readonly name = "VerificationError";
  }
  await expect(
    new MockActivityEnvironment().run(() =>
      retryOnlyWhenInterrupted(() =>
        Promise.reject(new VerificationError("checks failed")),
      ),
    ),
  ).rejects.toMatchObject({
    message: "checks failed",
    type: "VerificationError",
    nonRetryable: true,
  });
});

test("a worker shutdown stays an interruption even when the work reports a terminal error", async () => {
  const environment = new MockActivityEnvironment();
  const failure: unknown = await environment
    .run(() =>
      retryOnlyWhenInterrupted(async () => {
        await Promise.resolve();
        environment.cancel(
          "WORKER_SHUTDOWN",
          new ActivityCancellationDetails({ workerShutdown: true }),
        );
        throw ApplicationFailure.nonRetryable("billed generation failed");
      }),
    )
    .catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(CancelledFailure);
  expect(failure).toMatchObject({ message: "WORKER_SHUTDOWN" });
});

test.each([
  [1, 50, true],
  [2, 30, true],
  [2, 50, false],
])(
  "attempt %i starting %i minutes in is allowed: %s",
  async (attempt, elapsedMinutes, allowed) => {
    const work = vi.fn();
    const outcome = new MockActivityEnvironment({
      attempt,
      scheduledTimestampMs: Date.now() - elapsedMinutes * MINUTE_MS,
      scheduleToCloseTimeoutMs: 60 * MINUTE_MS,
    }).run(async () => {
      requireTimeForRetry(20 * MINUTE_MS);
      work();
      await Promise.resolve();
    });
    await (allowed
      ? expect(outcome).resolves.toBeUndefined()
      : expect(outcome).rejects.toMatchObject({
          type: "RenovateRetryDeadline",
          nonRetryable: true,
        }));
    expect(work).toHaveBeenCalledTimes(allowed ? 1 : 0);
  },
);
