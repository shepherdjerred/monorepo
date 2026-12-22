import { MockActivityEnvironment } from "@temporalio/testing";
import { afterEach, expect, test, vi } from "vitest";
import type { PlexExecution } from "@shepherdjerred/media/plex-events";
import { createPlexBoundConsumerActivities } from "./plex-consumers.ts";

afterEach(() => vi.restoreAllMocks());
const input = {
  operationId: "00000000-0000-4000-8000-000000000001",
  attemptId: "00000000-0000-4000-8000-000000000002",
  mediaId: "00000000-0000-4000-8000-000000000003",
  generation: 1,
};
const notification = {
  operationId: input.operationId,
  notificationId: "00000000-0000-4000-8000-000000000004",
};
function environment(at: number) {
  return new MockActivityEnvironment({
    scheduledTimestampMs: at,
    currentAttemptScheduledTimestampMs: at,
    scheduleToCloseTimeoutMs: 180_000,
    startToCloseTimeoutMs: 120_000,
    heartbeatTimeoutMs: 30_000,
  });
}

async function assertActiveExecution(execution: PlexExecution) {
  expect(execution.signal.aborted).toBe(false);
  await execution.checkpoint();
}

test("finalization and notification dispatch with active execution capabilities across lazy initialization", async () => {
  const at = Date.now();
  const activities = createPlexBoundConsumerActivities(() =>
    Promise.resolve({
      plexBinding: {
        finalizeMediaAcquisition: async (_input, execution) => {
          await assertActiveExecution(execution);
        },
        deliverMediaNotification: async (_input, execution) => {
          await assertActiveExecution(execution);
          return { status: "accepted" as const, reason: null };
        },
      },
    }),
  );
  await environment(at).run(activities.finalizeMediaAcquisition, input);
  await expect(
    environment(at).run(activities.deliverMediaNotification, notification),
  ).resolves.toEqual({ status: "accepted", reason: null });
});

test("both generic consumers sanitize lazy failures without serializing private causes or details", async () => {
  const at = Date.now();
  const activities = createPlexBoundConsumerActivities(() =>
    Promise.reject(new Error("private query URL")),
  );
  const failure = {
    type: "MediaActivityFailure",
    message: "Media Activity failed; inspect sanitized operation status",
    cause: undefined,
    details: undefined,
  };
  await expect(
    environment(at).run(activities.finalizeMediaAcquisition, input),
  ).rejects.toMatchObject(failure);
  await expect(
    environment(at).run(activities.deliverMediaNotification, notification),
  ).rejects.toMatchObject(failure);
});
