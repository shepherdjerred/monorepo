import { MockActivityEnvironment } from "@temporalio/testing";
import { afterEach, expect, test, vi } from "vitest";
import type { PlexExecution } from "@shepherdjerred/media/plex-events";
import {
  createPlexPublicationActivities,
  createPlexUpgradeVerificationActivity,
} from "./plex-publication.ts";

afterEach(() => vi.restoreAllMocks());

function environment(at = Date.now()) {
  return new MockActivityEnvironment({
    scheduledTimestampMs: at,
    currentAttemptScheduledTimestampMs: at,
    scheduleToCloseTimeoutMs: 180_000,
    startToCloseTimeoutMs: 120_000,
    heartbeatTimeoutMs: 30_000,
  });
}

const input = {
  operationId: "00000000-0000-4000-8000-000000000001",
  attemptId: "00000000-0000-4000-8000-000000000002",
  mediaId: "00000000-0000-4000-8000-000000000003",
  generation: 1,
};

test.each([
  "publishMediaToPlex",
  "publishRestoredMedia",
  "publishRolledBackMedia",
] as const)(
  "%s dispatches with active execution capability across lazy initialization",
  async (method) => {
    const dispatch = vi.fn((_received: unknown, execution: PlexExecution) => {
      expect(execution.signal.aborted).toBe(false);
      return Promise.resolve({
        status: "blocked" as const,
        reason: "expired_proof",
      });
    });
    const activities = createPlexPublicationActivities(() =>
      Promise.resolve({
        plexBinding: {
          publishMediaToPlex: dispatch,
          publishRestoredMedia: dispatch,
          publishRolledBackMedia: dispatch,
        },
      }),
    );
    await expect(environment().run(activities[method], input)).resolves.toEqual(
      { status: "blocked", reason: "expired_proof" },
    );
    expect(dispatch).toHaveBeenCalledExactlyOnceWith(input, expect.any(Object));
  },
);

test("upgrade verification dispatches the tagged attempt and blocks cancellation during lazy load", async () => {
  const attempt = {
    kind: "ordinary" as const,
    operationId: input.operationId,
    attemptId: input.attemptId,
    phase: "canonical" as const,
  };
  const dispatch = vi.fn((_received: unknown, execution: PlexExecution) => {
    expect(execution.signal.aborted).toBe(false);
    return Promise.resolve({
      status: "waiting" as const,
      reason: "plex_scan_pending",
    });
  });
  const load = () =>
    Promise.resolve({ plexBinding: { verifyMediaUpgradeInPlexV1: dispatch } });
  const verify = createPlexUpgradeVerificationActivity(load);
  await expect(environment().run(verify, attempt)).resolves.toEqual({
    status: "waiting",
    reason: "plex_scan_pending",
  });
  expect(dispatch).toHaveBeenCalledExactlyOnceWith(attempt, expect.any(Object));
  dispatch.mockClear();
  const cancelled = environment();
  const verifyCancelled = createPlexUpgradeVerificationActivity(() => {
    cancelled.cancel();
    return load();
  });
  await expect(cancelled.run(verifyCancelled, attempt)).rejects.toThrow(
    "cancelled",
  );
  expect(dispatch).not.toHaveBeenCalled();
});
