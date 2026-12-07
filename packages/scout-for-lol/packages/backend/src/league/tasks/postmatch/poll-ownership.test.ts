import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type * as SentryModule from "@sentry/bun";

const mocks = vi.hoisted(() => ({
  claimPostMatchPoll: vi.fn(),
  markPostMatchPollFailed: vi.fn(),
  captureMessage: vi.fn(),
}));

vi.mock("@sentry/bun", async (importOriginal) => ({
  ...(await importOriginal<typeof SentryModule>()),
  captureMessage: mocks.captureMessage,
}));

vi.mock("#src/league/tasks/recovery/app-state.ts", () => ({
  claimPostMatchPoll: mocks.claimPostMatchPoll,
  markPostMatchPollFailed: mocks.markPostMatchPollFailed,
}));

vi.mock("#src/database/index.ts", () => ({
  prisma: {
    $transaction: vi.fn(),
  },
}));

const { beginPollingRun, endPollingRun, resetPollingState } =
  await import("#src/league/tasks/postmatch/poll-ownership.ts");
const { discoverPostMatchIntents } =
  await import("#src/league/tasks/postmatch/match-history-polling.ts");
const { matchHistoryPollingSkipsTotal } = await import("#src/metrics/index.ts");

async function skipCount(reason: string): Promise<number> {
  const metric = await matchHistoryPollingSkipsTotal.get();
  return (
    metric.values.find((entry) => entry.labels.reason === reason)?.value ?? 0
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  resetPollingState();
  matchHistoryPollingSkipsTotal.reset();
});

afterEach(() => {
  vi.useRealTimers();
  resetPollingState();
});

describe("poll-ownership in-process lock", () => {
  test("skips a concurrent run with a different startedAt within five minutes", async () => {
    vi.useFakeTimers();
    const firstStart = new Date("2026-10-01T12:00:00.000Z");
    vi.setSystemTime(firstStart);

    const token1 = beginPollingRun(firstStart);
    expect(typeof token1).toBe("symbol");

    vi.advanceTimersByTime(60_000);
    const secondStart = new Date("2026-10-01T12:01:00.000Z");
    const token2 = beginPollingRun(secondStart);

    expect(token2).toBeUndefined();
    expect(await skipCount("concurrent_run")).toBe(1);
    expect(mocks.captureMessage).not.toHaveBeenCalled();
  });

  test("supersedes the prior token when a retry presents the same startedAt", async () => {
    vi.useFakeTimers();
    const claimAt = new Date("2026-10-01T12:00:00.000Z");
    vi.setSystemTime(claimAt);

    const attempt2Token = beginPollingRun(claimAt);
    expect(typeof attempt2Token).toBe("symbol");

    // Temporal retries the same activity 90s later with the same scheduledTimestampMs.
    vi.advanceTimersByTime(90_000);
    const attempt3Token = beginPollingRun(claimAt);

    expect(typeof attempt3Token).toBe("symbol");
    expect(attempt3Token).not.toBe(attempt2Token);
    expect(await skipCount("concurrent_run")).toBe(0);
    expect(await skipCount("timeout_reset")).toBe(0);
    expect(mocks.captureMessage).not.toHaveBeenCalled();
  });

  test("stale endPollingRun(oldToken) does not release a newer run's lock", () => {
    const claimAt = new Date("2026-10-01T12:00:00.000Z");
    const oldToken = beginPollingRun(claimAt);
    expect(oldToken).toBeDefined();

    const newToken = beginPollingRun(claimAt);
    expect(newToken).toBeDefined();
    expect(newToken).not.toBe(oldToken);

    // Abandoned Attempt 2 unwinds late and calls endPollingRun with its stale token.
    endPollingRun(oldToken);

    // Attempt 3 still owns the lock, so an unrelated concurrent run is skipped.
    const rivalToken = beginPollingRun(new Date("2026-10-01T12:02:00.000Z"));
    expect(rivalToken).toBeUndefined();

    // Once Attempt 3 releases its own token, the next run can acquire.
    endPollingRun(newToken);
    const nextToken = beginPollingRun(new Date("2026-10-01T12:03:00.000Z"));
    expect(typeof nextToken).toBe("symbol");
  });

  test("force-resets a stale lock after five minutes measured from wall-clock acquisition time", async () => {
    vi.useFakeTimers();
    // Claim instant is older than wall clock (e.g. a retried activity),
    // but timeout must be measured from acquiredAtMs, not startedAt.
    const oldClaimAt = new Date("2026-10-01T11:50:00.000Z");
    vi.setSystemTime(new Date("2026-10-01T12:00:00.000Z"));

    const token1 = beginPollingRun(oldClaimAt);
    expect(typeof token1).toBe("symbol");

    // 2 minutes after acquisition: still within 5m wall clock even though startedAt is 12m ago.
    vi.advanceTimersByTime(2 * 60_000);
    expect(
      beginPollingRun(new Date("2026-10-01T12:02:00.000Z")),
    ).toBeUndefined();
    expect(await skipCount("concurrent_run")).toBe(1);

    // Past 5 minutes from acquisition: force-resets and reports to Sentry.
    vi.advanceTimersByTime(4 * 60_000);
    const tokenAfterTimeout = beginPollingRun(
      new Date("2026-10-01T12:06:00.000Z"),
    );
    expect(typeof tokenAfterTimeout).toBe("symbol");
    expect(await skipCount("timeout_reset")).toBe(1);
    expect(mocks.captureMessage).toHaveBeenCalledOnce();
  });
});

describe("discoverPostMatchIntents abort signal lock release", () => {
  test("releases the in-process lock immediately when signal aborts a hung run", async () => {
    const hungClaim = Promise.withResolvers<{
      outcome: "held";
      since: Date | null;
    }>();
    mocks.claimPostMatchPoll.mockReturnValueOnce(hungClaim.promise);

    const controller = new AbortController();
    const firstStart = new Date("2026-10-01T12:00:00.000Z");
    const firstRun = discoverPostMatchIntents({
      startedAt: firstStart,
      signal: controller.signal,
    });

    // While the first run is hung, a different run sees the lock held.
    expect(
      beginPollingRun(new Date("2026-10-01T12:01:00.000Z")),
    ).toBeUndefined();

    // Activity deadline aborts the signal while the inner promise is still pending.
    controller.abort(new Error("deadline exceeded"));

    // Lock is released immediately so a subsequent run proceeds without waiting on firstRun.
    const nextStart = new Date("2026-10-01T12:02:00.000Z");
    mocks.claimPostMatchPoll.mockResolvedValueOnce({
      outcome: "held",
      since: firstStart,
    });
    const nextToken = beginPollingRun(nextStart);
    expect(typeof nextToken).toBe("symbol");

    // When the hung first run eventually settles, its finally must not clear nextToken's lock.
    hungClaim.resolve({ outcome: "held", since: null });
    await firstRun;

    expect(
      beginPollingRun(new Date("2026-10-01T12:03:00.000Z")),
    ).toBeUndefined();
    endPollingRun(nextToken);

    // Subsequent discoverPostMatchIntents proceeds cleanly into openPostMatchPoll.
    const thirdResult = await discoverPostMatchIntents({
      startedAt: new Date("2026-10-01T12:04:00.000Z"),
    });
    expect(thirdResult).toEqual({ outcome: "skipped" });
    expect(mocks.claimPostMatchPoll).toHaveBeenCalledTimes(2);
  });

  test("rejects immediately and leaves the lock free when passed an already-aborted signal", async () => {
    const controller = new AbortController();
    const reason = new Error("already aborted");
    controller.abort(reason);

    await expect(
      discoverPostMatchIntents({
        startedAt: new Date("2026-10-01T12:00:00.000Z"),
        signal: controller.signal,
      }),
    ).rejects.toBe(reason);

    expect(mocks.claimPostMatchPoll).not.toHaveBeenCalled();

    const nextToken = beginPollingRun(new Date("2026-10-01T12:01:00.000Z"));
    expect(typeof nextToken).toBe("symbol");
    endPollingRun(nextToken);
  });
});
