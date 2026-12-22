import { MockActivityEnvironment } from "@temporalio/testing";

export function createFeedActivityTestInput() {
  return {
    schemaVersion: 1 as const,
    operationId: crypto.randomUUID(),
    sourceId: crypto.randomUUID(),
    cursor: null,
  };
}

export function createFeedActivityEnvironment(at: number) {
  return new MockActivityEnvironment({
    scheduledTimestampMs: at,
    currentAttemptScheduledTimestampMs: at,
    startToCloseTimeoutMs: 120_000,
    scheduleToCloseTimeoutMs: 180_000,
    heartbeatTimeoutMs: 30_000,
  });
}
