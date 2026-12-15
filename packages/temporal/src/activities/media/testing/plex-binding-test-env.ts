import { MockActivityEnvironment } from "@temporalio/testing";
import { expect, vi } from "vitest";
import type { PlexBindingExecution } from "@shepherdjerred/media/plex-binding";

export function createPlexBindingTestEnvironment(
  at: number,
  options: {
    startToCloseTimeoutMs?: number;
    scheduleToCloseTimeoutMs?: number;
  } = {},
) {
  const startToCloseTimeoutMs = options.startToCloseTimeoutMs ?? 120_000;
  return new MockActivityEnvironment({
    scheduledTimestampMs: at,
    currentAttemptScheduledTimestampMs: at,
    scheduleToCloseTimeoutMs:
      options.scheduleToCloseTimeoutMs ?? startToCloseTimeoutMs * 2,
    startToCloseTimeoutMs,
    heartbeatTimeoutMs: 30_000,
  });
}

export function createRetainedClockCheck(
  at: number,
  expectedWindowMs: number,
  options: { assertExpiredNow?: boolean } = {},
) {
  return vi.fn((execution: PlexBindingExecution) => {
    expect(execution.observed.wall).toBe(at);
    expect(execution.expiresAtMs).toBe(at + expectedWindowMs);
    if (options.assertExpiredNow === true) {
      expect(Date.now()).toBeGreaterThan(execution.expiresAtMs);
    }
    execution.assertActive();
  });
}

export function createRetainedDispatch<T>(
  at: number,
  expectedWindowMs: number,
  result: T,
  options: { assertExpiredNow?: boolean } = {},
) {
  const check = createRetainedClockCheck(at, expectedWindowMs, options);
  return vi.fn((_input: unknown, execution: PlexBindingExecution) => {
    check(execution);
    return Promise.resolve(result);
  });
}
